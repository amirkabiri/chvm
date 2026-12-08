import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import lockfile from 'proper-lockfile';
import { fetchHttp } from './http-transport.js';

export const firefoxMozillaProvider = 'firefox-mozilla' as const;
// Exact, separately audited archives; never resolve a moving version alias.
interface FirefoxPin {
  readonly version: string;
  readonly appVersion: string;
  readonly buildId: string;
  readonly compressedBytes: number;
  readonly expandedBytes: number;
  readonly files: number;
  readonly sha256: string;
}

const pins = [
  {
    version: '140.0esr',
    appVersion: '140.0',
    buildId: '20250617121454',
    compressedBytes: 74_826_668,
    expandedBytes: 279_661_049,
    files: 49,
    sha256: '275b6a15b61553469d18cf5ec9d3571e2e82c1e661702a83a695f13b94d80543',
  },
  {
    version: '153.8.0esr',
    appVersion: '153.8.0',
    buildId: '20261117185949',
    compressedBytes: 86_023_884,
    expandedBytes: 325_254_276,
    files: 53,
    sha256: 'a252c83e79b5520d452c6d49917c4ab3482ba9f35f856477b6c545efc5c493ac',
  },
  {
    version: '153.9.0esr',
    appVersion: '153.9.0',
    buildId: '20261202012535',
    compressedBytes: 85_495_448,
    expandedBytes: 323_228_943,
    files: 53,
    sha256: '59d3245692ab4522bac50a8fe06d55e5783f95fe0bae9416bc93b113d3d8bc99',
  },
] as const satisfies readonly FirefoxPin[];
const platform = 'linux64';
const locale = 'en-US';
const archiveRoot = 'firefox';
const receiptName = 'verified-artifact.json';
const runFile = promisify(execFile);

function receiptFor(pin: FirefoxPin) {
  return {
    schemaVersion: 1,
    provider: firefoxMozillaProvider,
    version: pin.version,
    buildId: pin.buildId,
    platform,
    locale,
    sha256: pin.sha256,
  } as const;
}

const requiredFiles = [
  'firefox', 'firefox-bin', 'libxul.so', 'omni.ja', 'browser/omni.ja', 'application.ini', 'platform.ini',
] as const;

interface LocatedFirefox {
  schemaVersion: 1;
  provider: typeof firefoxMozillaProvider;
  versionLabel: string;
  buildId: string;
  executablePath: string;
}

function requirePin(version: string): FirefoxPin {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    throw new Error('The Mozilla Firefox preview only supports Linux x64.');
  }
  const pin = pins.find(candidate => candidate.version === version);
  if (!pin) {
    throw new Error('The Mozilla Firefox preview requires exact version ' + pins.map(item => item.version).join(' or ') + '.');
  }
  return pin;
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

async function plainDir(path: string, create = false): Promise<string> {
  if (create) {
    await mkdir(path, { mode: 0o700 }).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    });
  }
  const info = await lstat(path);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o022) !== 0) {
    throw new Error('Unsafe Mozilla Firefox storage directory; expected an owned, non-shared real directory.');
  }
  return path;
}

async function providerDir(home: string, create = false): Promise<string> {
  if (create) await mkdir(home, { recursive: true, mode: 0o700 });
  const root = await plainDir(await realpath(home));
  const providers = await plainDir(join(root, 'providers'), create);
  const provider = await plainDir(join(providers, firefoxMozillaProvider), create);
  return plainDir(join(provider, platform), create);
}

async function regularFile(path: string, maxSize = Number.MAX_SAFE_INTEGER) {
  const info = await lstat(path);
  if (!info.isFile() || info.size > maxSize) {
    throw new Error('Unexpected Mozilla Firefox installation file.');
  }
  return info;
}

async function validateElf(path: string): Promise<void> {
  if (await regularFile(path).then(info => (info.mode & 0o111) === 0) || /[\r\n]/.test(path)) {
    throw new Error('Mozilla Firefox is not a regular executable file.');
  }
  await access(path, constants.X_OK);
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const header = Buffer.alloc(20);
    const { bytesRead } = await fd.read(header, 0, header.length, 0);
    if (bytesRead !== header.length || header.readUInt32BE(0) !== 0x7f454c46 ||
        header[4] !== 2 || header[5] !== 1 || header.readUInt16LE(18) !== 0x3e) {
      throw new Error('The Mozilla Firefox executable is not a Linux x64 ELF binary.');
    }
  } finally {
    await fd.close();
  }
}

// Corroborate the shipped application metadata, not the live browser version.
function matchesApplicationMetadata(metadata: string, pin: FirefoxPin): boolean {
  const pending = new Map([
    ['name', 'Name=Firefox'],
    ['version', 'Version=' + pin.appVersion],
    ['buildid', 'BuildID=' + pin.buildId],
  ]);
  let seenApp = false;
  let inApp = false;
  for (const raw of metadata.split(/\r\n|\n|\r/)) {
    const line = raw.trim();
    if (line.startsWith('[')) {
      inApp = /^\[\s*App\s*\]/i.test(line);
      if (inApp) {
        if (seenApp || line !== '[App]') return false;
        seenApp = true;
      }
      continue;
    }
    if (!inApp) continue;
    const key = /^(Name|Version|BuildID)\s*=/i.exec(line)?.[1]?.toLowerCase();
    if (key === undefined) continue;
    if (pending.get(key) !== line) return false;
    pending.delete(key);
  }
  return seenApp && pending.size === 0;
}

async function executableIn(installation: string, pin: FirefoxPin): Promise<string> {
  const directory = await plainDir(join(installation, archiveRoot));
  await plainDir(join(directory, 'browser'));
  for (const item of requiredFiles) await regularFile(join(directory, item));
  const metadataPath = join(directory, 'application.ini');
  await regularFile(metadataPath, 16_384);
  const metadata = await readFile(metadataPath, 'utf8');
  if (!matchesApplicationMetadata(metadata, pin)) {
    throw new Error('The Mozilla Firefox installation does not match the pinned application build.');
  }
  const binary = join(directory, 'firefox');
  await validateElf(binary);
  await validateElf(join(directory, 'firefox-bin'));
  return binary;
}

async function readLocation(installation: string, pin: FirefoxPin): Promise<LocatedFirefox> {
  await plainDir(installation);
  const marker = join(installation, receiptName);
  await regularFile(marker, 4096);
  const found: unknown = JSON.parse(await readFile(marker, 'utf8'));
  if (found === null || typeof found !== 'object' || Array.isArray(found) ||
      Object.entries(receiptFor(pin)).some(([key, value]) => (found as Record<string, unknown>)[key] !== value)) {
    throw new Error('The Mozilla Firefox installation receipt does not match the pinned artifact.');
  }
  return {
    schemaVersion: 1,
    provider: firefoxMozillaProvider,
    versionLabel: pin.version,
    buildId: pin.buildId,
    executablePath: await executableIn(installation, pin),
  };
}

export async function findFirefoxMozilla(version: string, home: string): Promise<LocatedFirefox> {
  const pin = requirePin(version);
  try {
    return await readLocation(join(await providerDir(home), pin.version), pin);
  } catch (error) {
    if (missing(error)) throw new Error('Mozilla Firefox is not installed or its installation is incomplete.');
    throw error;
  }
}

async function downloadVerifiedArchive(path: string, pin: FirefoxPin): Promise<void> {
  const archiveUrl = 'https://archive.mozilla.org/pub/firefox/releases/' +
    pin.version + '/linux-x86_64/' + locale + '/firefox-' + pin.version + '.tar.xz';
  const response = await fetchHttp(archiveUrl, {
    signal: AbortSignal.timeout(180_000), rejectRedirects: true,
  });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Mozilla Firefox archive request failed: HTTP ' + response.status + '.');
  }
  const reader = response.body.getReader();
  const hash = createHash('sha256');
  let bytes = 0;
  async function* verifiedSource() {
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) return;
        bytes += next.value.byteLength;
        if (bytes > pin.compressedBytes) throw new Error('Mozilla Firefox archive exceeded its pinned size.');
        const data = Buffer.from(next.value);
        hash.update(data);
        yield data;
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
  await pipeline(verifiedSource(), createWriteStream(path, { flags: 'wx', mode: 0o600 }));
  if (bytes !== pin.compressedBytes || hash.digest('hex') !== pin.sha256) {
    throw new Error('Mozilla Firefox archive failed pinned size or SHA-256 verification.');
  }
}

const listingRow = /^-(?:[r-][w-][x-])(?:[r-]-[x-]){2}\s+\d+\/\d+\s+(\d+)\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}(?:\.\d+)?\s+(firefox\/[A-Za-z0-9_.+/-]+)$/;
type InventoryLimits = Pick<FirefoxPin, 'files' | 'expandedBytes'>;

export function parseMozillaTarListing(listing: string, pin: InventoryLimits): Map<string, number> {
  const rows = listing.endsWith('\n') ? listing.slice(0, -1).split('\n') : listing.split('\n');
  const inventory = new Map<string, number>();
  let total = 0;
  for (const row of rows) {
    const hit = listingRow.exec(row);
    if (!hit) throw new Error('Unexpected file type, mode, or name in the pinned Mozilla archive.');
    const [, encodedSize, name] = hit;
    const parts = name.split('/');
    const size = Number(encodedSize);
    if (parts.some(item => !item || item === '.' || item === '..') ||
        inventory.has(name) || !Number.isSafeInteger(size) || size < 0 ||
        size > pin.expandedBytes || (total += size) > pin.expandedBytes ||
        inventory.size >= pin.files) {
      throw new Error('Unexpected path, duplicate entry, or size in the pinned Mozilla archive.');
    }
    inventory.set(name, size);
  }
  for (const path of inventory.keys()) {
    for (let parent = dirname(path); parent !== '.'; parent = dirname(parent)) {
      if (inventory.has(parent)) throw new Error('Conflicting file and directory in the pinned Mozilla archive.');
    }
  }
  return inventory;
}

async function gnuTar(args: string[], stage: 'list' | 'extract'): Promise<string> {
  try {
    // Empty ambient environment except fixed tool search path and deterministic listing locale.
    // This also prevents caller-supplied TAR_OPTIONS or XZ_OPT from changing extraction.
    const output = await runFile('/usr/bin/tar', args, {
      env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
      timeout: 60_000,
      maxBuffer: 64 * 1024,
    });
    if (output.stderr.trim()) throw new Error('Unexpected GNU tar diagnostic.');
    return output.stdout;
  } catch {
    throw new Error('Failed to ' + stage + ' the verified Mozilla archive with /usr/bin/tar. GNU tar and xz are required.');
  }
}

async function extractVerifiedArchive(archive: string, payload: string, pin: FirefoxPin): Promise<void> {
  // --absolute-names is deliberately confined to listing: inspect raw names
  // rather than allowing GNU tar to silently strip an initial slash.
  const listing = await gnuTar([
    '--list', '--xz', '--verbose', '--numeric-owner', '--full-time', '--quoting-style=escape',
    '--absolute-names', '--file=' + archive,
  ], 'list');
  const expected = parseMozillaTarListing(listing, pin);
  if (expected.size !== pin.files || [...expected.values()].reduce((acc, size) => acc + size, 0) !== pin.expandedBytes ||
      requiredFiles.some(item => !expected.has(archiveRoot + '/' + item))) {
    throw new Error('The Mozilla archive inventory does not match the exact reviewed artifact.');
  }

  const directories = new Set<string>();
  for (const file of expected.keys()) {
    for (let parent = dirname(file); parent !== '.'; parent = dirname(parent)) directories.add(parent);
  }
  // The reviewed archive contains only files. Precreate its inferred directories
  // privately so GNU tar does not create group-writable parents under a permissive umask.
  for (const directory of directories) await mkdir(join(payload, directory), { recursive: true, mode: 0o700 });

  await gnuTar([
    '--extract', '--xz', '--file=' + archive, '--directory=' + payload,
    '--no-same-owner', '--no-same-permissions', '--keep-old-files',
    '--no-acls', '--no-selinux', '--no-xattrs',
  ], 'extract');

  const remaining = new Map(expected);
  async function verify(dir: string): Promise<void> {
    for (const item of await readdir(dir)) {
      const file = join(dir, item);
      const rel = relative(payload, file);
      const info = await lstat(file);
      if ((info.mode & 0o7022) !== 0 || info.uid !== process.getuid?.()) {
        throw new Error('Unexpected ownership or permission mode in the Mozilla payload.');
      }
      if (info.isDirectory() && directories.has(rel)) await verify(file);
      else if (info.isFile() && remaining.get(rel) === info.size) remaining.delete(rel);
      else throw new Error('Unexpected entry in the extracted Mozilla Firefox payload.');
    }
  }
  await verify(payload);
  if (remaining.size !== 0) throw new Error('Mozilla Firefox archive extraction was incomplete.');
}

export async function installFirefoxMozilla(version: string, home: string): Promise<LocatedFirefox> {
  const pin = requirePin(version);
  if (process.getuid?.() === 0) throw new Error('Install the Mozilla Firefox preview as a non-root user.');
  const directory = await providerDir(home, true);
  const installation = join(directory, pin.version);
  const release = await lockfile.lock(directory, {
    retries: { retries: 12, minTimeout: 300, maxTimeout: 2500 },
  });
  try {
    const exists = await lstat(installation).then(() => true, error => {
      if (missing(error)) return false;
      throw error;
    });
    if (exists) return await readLocation(installation, pin);
    const stage = await mkdtemp(join(directory, '.staging-'));
    try {
      const archive = join(stage, 'firefox.tar.xz');
      const payload = await plainDir(join(stage, 'payload'), true);
      await downloadVerifiedArchive(archive, pin);
      await extractVerifiedArchive(archive, payload, pin);
      await executableIn(payload, pin);
      await writeFile(join(payload, receiptName), JSON.stringify(receiptFor(pin)), { flag: 'wx', mode: 0o400 });
      await rename(payload, installation);
      return await readLocation(installation, pin);
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  } finally {
    await release();
  }
}
