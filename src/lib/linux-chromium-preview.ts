import AdmZip from 'adm-zip';
import lockfile from 'proper-lockfile';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import {
  lstat, mkdir, mkdtemp, open, opendir, realpath, rm, rmdir, writeFile,
  type FileHandle,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fetchHttp } from './http-transport.js';
import { writeVerifiedHistoricalArchive } from './historical-snapshot.js';
import reviewed from './linux-preview-93.0.4532.0-x64.json';

export const linuxChromiumPreviewProvider = 'chromium-linux-preview' as const;
const pin = {
  version: '93.0.4532.0',
  revision: '888991',
  generation: '1622756222334857',
  bytes: 146_202_363,
  sha256: 'bb92dd89f02b7d9fcafadebf07994706555c96ccf9fe949572be04e4fa1ddaa2',
} as const;
const archiveRoot = 'chrome-linux';
const receiptFile = 'verified-artifact.json';
const archiveUrl = 'https://storage.googleapis.com/download/storage/v1/b/' +
  'chromium-browser-snapshots/o/Linux_x64%2F888991%2Fchrome-linux.zip?alt=media&generation=' + pin.generation;
const inventory = new Map(Object.entries(reviewed.files));
const directories = new Set(reviewed.directories);
const receipt = JSON.stringify({
  schemaVersion: 1, provider: linuxChromiumPreviewProvider, versionLabel: pin.version,
  revision: pin.revision, platform: 'linux64', generation: pin.generation, sha256: pin.sha256,
});
const receiptBytes = Buffer.from(receipt);
const receiptDigest = createHash('sha256').update(receiptBytes).digest('hex');

function mismatch(): never {
  throw new Error('Installed Linux Chromium does not match the reviewed snapshot. Use a new private CHVM_HOME.');
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

function exactDirectoryMode(info: Stats, uid: number): boolean {
  return info.isDirectory() && info.uid === uid && (info.mode & 0o7777) === 0o700;
}

function sameObject(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.ctimeMs === b.ctimeMs && a.mode === b.mode;
}

function sameInode(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

const openDirectory = (path: string) => open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);

function fdPath(file: FileHandle): string {
  return '/proc/self/fd/' + file.fd;
}

async function requireTarget(version: string): Promise<number> {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    throw new Error('The Chromium Linux preview requires Ubuntu 22.04 x64.');
  }
  const uid = process.getuid?.();
  if (uid === undefined || uid === 0 || process.geteuid?.() !== uid) {
    throw new Error('Use the Chromium Linux preview as a non-root user.');
  }
  if (version !== '93' && version !== pin.version) {
    throw new Error('The Chromium Linux preview requires 93 or exact version ' + pin.version + '.');
  }
  const os = await open('/etc/os-release', 'r');
  try {
    const buffer = Buffer.alloc(8193);
    const { bytesRead } = await os.read(buffer, 0, buffer.length, 0);
    if (bytesRead > 8192) throw new Error('Could not identify Ubuntu 22.04.');
    const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
    if (lines.filter(line => /^ID=/.test(line)).length !== 1 ||
        lines.filter(line => /^VERSION_ID=/.test(line)).length !== 1 ||
        !lines.includes('ID=ubuntu') || !lines.includes('VERSION_ID="22.04"')) {
      throw new Error('The Chromium Linux preview requires Ubuntu 22.04 x64.');
    }
  } finally {
    await os.close();
  }
  return uid;
}

async function privateDirectory(path: string, uid: number, create = false, allowReadable = false): Promise<void> {
  if (create) {
    if (await realpath(dirname(path)) !== dirname(path)) mismatch();
    await mkdir(path, { mode: 0o700 }).catch(error => { if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error; });
  }
  const info = await lstat(path);
  if ((allowReadable ? !info.isDirectory() || info.uid !== uid || (info.mode & 0o7022) !== 0 :
       !exactDirectoryMode(info, uid)) || await realpath(path) !== path) mismatch();
}

async function providerDirectory(home: string, uid: number, create = false): Promise<string> {
  if (!isAbsolute(home) || resolve(home) !== home || /[\x00-\x1f\x7f]/.test(home)) mismatch();
  await privateDirectory(home, uid, create, true);
  const providers = join(home, 'providers');
  await privateDirectory(providers, uid, create);
  const directory = join(providers, linuxChromiumPreviewProvider);
  await privateDirectory(directory, uid, create);
  return directory;
}

type FilePin = { size: number; sha256: string; executable: boolean };
async function verifyFile(path: string, expected: FilePin, uid: number, keep = false): Promise<FileHandle | undefined> {
  const first = await lstat(path);
  if (!first.isFile() || first.uid !== uid || first.nlink !== 1 || first.size !== expected.size ||
      (first.mode & 0o7777) !== (expected.executable ? 0o500 : 0o400)) mismatch();
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let retained = false;
  try {
    const before = await fd.stat();
    if (!sameObject(first, before) || !before.isFile() || before.size !== expected.size || before.nlink !== 1) mismatch();
    let bytes = 0;
    const hash = createHash('sha256');
    if (expected.size) {
      for await (const chunk of fd.createReadStream({ start: 0, end: expected.size - 1, autoClose: false })) {
        bytes += chunk.byteLength;
        hash.update(chunk);
      }
    }
    const after = await fd.stat();
    if (bytes !== expected.size || hash.digest('hex') !== expected.sha256 ||
        !sameObject(before, after) || !sameObject(after, await lstat(path))) mismatch();
    if (keep) {
      retained = true;
      return fd;
    }
    return undefined;
  } finally {
    if (!retained) await fd.close();
  }
}

async function verifyTree(root: string, uid: number, holdExecutable = false): Promise<{ executablePath: string; held?: FileHandle }> {
  let held: FileHandle | undefined;
  const stagedExecutable = archiveRoot + '/chrome';
  const remainingFiles = new Map<string, FilePin>(inventory);
  remainingFiles.set(receiptFile, { size: receiptBytes.length, sha256: receiptDigest, executable: false });
  const remainingDirs = new Set(directories);
  async function visit(path: string, name: string): Promise<void> {
    const fd = await openDirectory(path);
    try {
      const before = await fd.stat();
      if (!exactDirectoryMode(before, uid)) mismatch();
      for await (const entry of await opendir(fdPath(fd))) {
        const child = name ? name + '/' + entry.name : entry.name;
        const anchored = join(fdPath(fd), entry.name);
        if (remainingDirs.delete(child)) {
          await visit(anchored, child);
        } else {
          const expected = remainingFiles.get(child);
          if (expected === undefined) mismatch();
          const verified = await verifyFile(anchored, expected, uid, holdExecutable && child === stagedExecutable);
          if (verified) held = verified;
          remainingFiles.delete(child);
        }
      }
      if (!sameObject(before, await fd.stat()) || !sameObject(before, await lstat(path))) mismatch();
    } finally {
      await fd.close();
    }
  }
  try {
    await privateDirectory(root, uid);
    await visit(root, '');
    if (remainingFiles.size || remainingDirs.size || (holdExecutable && !held)) mismatch();
  } catch {
    await held?.close();
    mismatch();
  }
  return { executablePath: join(root, stagedExecutable), held };
}

async function unpack(archive: string, payload: string, uid: number): Promise<void> {
  if (reviewed.archiveSha256 !== pin.sha256 || reviewed.upstreamRevision !== pin.revision ||
      inventory.size !== 137 || directories.size !== 9 || reviewed.fileBytes !== 413_360_767) mismatch();
  const entries = new AdmZip(archive).getEntries();
  if (entries.length !== inventory.size + directories.size) mismatch();
  const seen = new Set<string>();
  for (const entry of entries) {
    const raw = entry.rawEntryName.toString('utf8');
    if (raw !== entry.entryName) mismatch();
    const path = entry.isDirectory ? raw.replace(/\/$/, '') : raw;
    if (seen.has(path)) mismatch();
    seen.add(path);
    const type = (entry.attr >>> 16) & 0o170000;
    if (entry.isDirectory ? !directories.has(path) || type !== 0o040000 : !inventory.has(path) || type !== 0o100000) {
      mismatch();
    }
  }
  for (const folder of [...directories].sort()) {
    await privateDirectory(join(payload, folder), uid, true);
  }
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const expected = inventory.get(entry.entryName);
    if (!expected || entry.header.size !== expected.size ||
        !!((entry.attr >>> 16) & 0o111) !== expected.executable) mismatch();
    const data = entry.getData();
    if (data.byteLength !== expected.size || createHash('sha256').update(data).digest('hex') !== expected.sha256) mismatch();
    await writeFile(join(payload, entry.entryName), data, { flag: 'wx', mode: expected.executable ? 0o500 : 0o400 });
  }
  await writeFile(join(payload, receiptFile), receipt, { flag: 'wx', mode: 0o400 });
}

function located(executablePath: string) {
  return { schemaVersion: 1, provider: linuxChromiumPreviewProvider, versionLabel: pin.version,
    revision: pin.revision, executablePath } as const;
}

export async function installLinuxChromiumPreview(version: string, home: string) {
  const uid = await requireTarget(version);
  const directory = await providerDirectory(home, uid, true);
  const installation = join(directory, pin.version);
  const release = await lockfile.lock(directory, { retries: { retries: 12, minTimeout: 300, maxTimeout: 2500 } });
  try {
    const exists = await lstat(installation).then(() => true, error => {
      if (missing(error)) return false;
      throw error;
    });
    if (exists) return located((await verifyTree(installation, uid)).executablePath);

    const parent = await openDirectory(directory);
    let stageHandle: FileHandle | undefined;
    let stage: string | undefined;
    try {
      if (!exactDirectoryMode(await parent.stat(), uid) || !sameInode(await parent.stat(), await lstat(directory))) mismatch();
      stage = await mkdtemp(join(directory, '.stage-'));
      stageHandle = await openDirectory(join(fdPath(parent), basename(stage)));
      if (!exactDirectoryMode(await stageHandle.stat(), uid) || !sameInode(await stageHandle.stat(), await lstat(stage))) mismatch();
      const archive = join(fdPath(stageHandle), 'chrome.zip');
      const response = await fetchHttp(archiveUrl, { signal: AbortSignal.timeout(300_000), rejectRedirects: true });
      await writeVerifiedHistoricalArchive(response, archive, pin);
      await privateDirectory(directory, uid);
      if (!sameInode(await parent.stat(), await lstat(directory))) mismatch();
      // A new, exclusive directory is the no-replace boundary. Incomplete destinations
      // stay uncommitted and are never adopted or overwritten on a later request.
      await mkdir(installation, { mode: 0o700 });
      await privateDirectory(installation, uid);
      await unpack(archive, installation, uid);
      return located((await verifyTree(installation, uid)).executablePath);
    } finally {
      try {
        if (stage && stageHandle) {
          const anchored = join(fdPath(parent), basename(stage));
          if (await realpath(directory) !== directory || !sameInode(await parent.stat(), await lstat(directory)) ||
              !sameInode(await stageHandle.stat(), await lstat(anchored))) mismatch();
          await rm(anchored, { recursive: true });
        }
      } catch {
        console.warn('Could not safely remove the Chromium preview staging directory; it was left in place.');
      } finally {
        await stageHandle?.close();
        await parent.close();
      }
    }
  } finally {
    await release();
  }
}

export async function findLinuxChromiumPreview(version: string, home: string) {
  const uid = await requireTarget(version);
  try {
    const directory = await providerDirectory(home, uid);
    const installation = join(directory, pin.version);
    await lstat(installation);
    return located((await verifyTree(installation, uid)).executablePath);
  } catch (error) {
    if (missing(error)) throw new Error('Install Chromium 93 with --provider chromium-linux-preview before opening it.');
    throw error;
  }
}

export async function openLinuxChromiumPreview(version: string, home: string, disableCors?: boolean): Promise<void> {
  if (disableCors) throw new Error('The Chromium Linux preview requires normal browser protections.');
  const uid = await requireTarget(version);
  if (!process.env.DISPLAY) throw new Error('The Chromium Linux preview requires a graphical X11 session.');
  const directory = await providerDirectory(home, uid);
  const release = await lockfile.lock(directory, { retries: { retries: 12, minTimeout: 300, maxTimeout: 2500 } });
  try {
    const installation = join(directory, pin.version);
    const { executablePath, held } = await verifyTree(installation, uid, true);
    if (!held) mismatch();
    try {
      const profiles = join(directory, 'launch-profiles');
      await privateDirectory(profiles, uid, true);
      const profile = await mkdtemp(join(profiles, 'profile-'));
      const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', HOME: profile, LANG: 'C.UTF-8',
        DISPLAY: process.env.DISPLAY, XDG_CONFIG_HOME: join(profile, 'config'), XDG_CACHE_HOME: join(profile, 'cache') };
      if (process.env.XAUTHORITY) env.XAUTHORITY = process.env.XAUTHORITY;
      try {
        console.warn('Historical Chromium preview: use trusted local compatibility tests only.');
        if (!sameObject(await held.stat(), await lstat(executablePath))) mismatch();
        await new Promise<void>((complete, fail) => {
          // Dispatch the reviewed regular file through its held descriptor, never a new path lookup.
          const child = spawn('/proc/self/fd/3', [
            '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check',
            '--disable-background-networking', 'about:blank',
          ], { argv0: executablePath, shell: false, detached: true,
            stdio: ['ignore', 'ignore', 'ignore', held.fd], cwd: profile, env });
          child.once('error', () => fail(new Error('Chromium startup could not be dispatched.')));
          child.once('spawn', () => { child.unref(); complete(); });
        });
      } catch (error) {
        await rmdir(profile).catch(() => { /* Remove only an empty, unused profile. */ });
        throw error;
      }
      console.log('Chromium ' + pin.version + ' launch dispatched.');
    } finally {
      await held.close();
    }
  } finally {
    await release();
  }
}
