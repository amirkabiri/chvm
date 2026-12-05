import AdmZip from 'adm-zip';
import lockfile from 'proper-lockfile';
import { createHash } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, open, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fetchHttp } from './http-transport.js';

export const chromeForTestingProvider = 'chrome-for-testing' as const;
const pins = [{
  platform: 'linux64',
  version: '158.0.8127.107',
  revision: '1727472',
  bytes: 208_053_173,
  sha256: '6cd5523dce2a8fe69e1578f36602afcee2ddda3d89ca8030abe25d60929353f7',
}, {
  platform: 'linux64',
  version: '156.0.8078.80',
  revision: '1706539',
  bytes: 201_329_937,
  sha256: 'b711c720f774be355197f32edf37e0651418ba036d92446ee2da19ac017540a7',
}] as const;
type Pin = (typeof pins)[number];
const archiveRoot = 'chrome-linux64';
const receiptName = 'verified-artifact.json';
const catalogUrl = (pin: Pin) => 'https://googlechromelabs.github.io/chrome-for-testing/' + pin.version + '.json';
const archiveUrl = (pin: Pin) => 'https://storage.googleapis.com/chrome-for-testing-public/' +
  pin.version + '/' + pin.platform + '/' + archiveRoot + '.zip';

const receiptFor = (pin: Pin) => ({
  schemaVersion: 1,
  provider: chromeForTestingProvider,
  version: pin.version,
  revision: pin.revision,
  platform: pin.platform,
  sha256: pin.sha256,
} as const);

interface LocatedChromeForTesting {
  schemaVersion: 1;
  provider: typeof chromeForTestingProvider;
  versionLabel: string;
  revision: string;
  executablePath: string;
}

function requirePin(version: string): Pin {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    throw new Error('The Chrome for Testing preview only supports Linux x64.');
  }
  const pin = pins.find(item => item.version === version);
  if (!pin) {
    throw new Error('The Chrome for Testing preview requires exact version: ' + pins.map(item => item.version).join(' or ') + '.');
  }
  return pin;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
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
  if (!(await lstat(path)).isDirectory()) {
    throw new Error('Unsafe Chrome for Testing storage directory; expected a real directory.');
  }
  return path;
}

async function providerDir(home: string, pin: Pin, create = false): Promise<string> {
  if (create) await mkdir(home, { recursive: true, mode: 0o700 });
  const root = await realpath(home);
  const providers = await plainDir(join(root, 'providers'), create);
  const provider = await plainDir(join(providers, chromeForTestingProvider), create);
  return plainDir(join(provider, pin.platform), create);
}

async function executableIn(installation: string): Promise<string> {
  const directory = await plainDir(join(installation, archiveRoot));
  const executable = join(directory, 'chrome');
  const info = await lstat(executable);
  if (!info.isFile() || (info.mode & 0o111) === 0 || /[\r\n]/.test(executable)) {
    throw new Error('Chrome for Testing is not a regular executable file.');
  }
  await access(executable, constants.X_OK);
  const file = await open(executable, 'r');
  try {
    const header = Buffer.alloc(20);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    if (bytesRead !== header.length || header.readUInt32BE(0) !== 0x7f454c46 ||
      header[4] !== 2 || header[5] !== 1 || header.readUInt16LE(18) !== 0x3e) {
      throw new Error('The Chrome for Testing executable is not a Linux x64 ELF binary.');
    }
  } finally {
    await file.close();
  }
  return executable;
}

async function readLocation(installation: string, pin: Pin): Promise<LocatedChromeForTesting> {
  await plainDir(installation);
  const marker = join(installation, receiptName);
  const info = await lstat(marker);
  if (!info.isFile() || info.size > 4096) {
    throw new Error('The Chrome for Testing installation receipt is invalid.');
  }
  const found: unknown = JSON.parse(await readFile(marker, 'utf8'));
  if (!isObject(found) || Object.entries(receiptFor(pin)).some(([key, value]) => found[key] !== value)) {
    throw new Error('The Chrome for Testing installation receipt does not match the pinned artifact.');
  }
  return {
    schemaVersion: 1,
    provider: chromeForTestingProvider,
    versionLabel: pin.version,
    revision: pin.revision,
    executablePath: await executableIn(installation),
  };
}

export async function findChromeForTesting(
  version: string,
  home: string
): Promise<LocatedChromeForTesting> {
  const pin = requirePin(version);
  try {
    return await readLocation(join(await providerDir(home, pin), pin.version), pin);
  } catch (error) {
    if (missing(error)) {
      throw new Error('Chrome for Testing is not installed or its installation is incomplete.');
    }
    throw error;
  }
}

async function* readBounded(response: Response, limit: number) {
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Chrome for Testing request failed: HTTP ' + response.status + '.');
  }
  const reader = response.body.getReader();
  try {
    let bytes = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) return;
      bytes += next.value.byteLength;
      if (bytes > limit) throw new Error('Chrome for Testing response exceeded its size limit.');
      yield Buffer.from(next.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function matchesPinnedCatalog(value: unknown, pin: Pin): boolean {
  if (!isObject(value) || value.version !== pin.version || value.revision !== pin.revision ||
    !isObject(value.downloads) || !Array.isArray(value.downloads.chrome)) return false;
  const candidates = value.downloads.chrome.filter(row => isObject(row) && row.platform === pin.platform);
  return candidates.length === 1 && candidates[0].url === archiveUrl(pin);
}

async function downloadVerifiedArchive(path: string, pin: Pin): Promise<void> {
  const catalog = await fetchHttp(catalogUrl(pin), { signal: AbortSignal.timeout(20_000), rejectRedirects: true });
  const chunks: Buffer[] = [];
  for await (const chunk of readBounded(catalog, 64 * 1024)) chunks.push(chunk);
  if (!matchesPinnedCatalog(JSON.parse(Buffer.concat(chunks).toString('utf8')), pin)) {
    throw new Error('The official Chrome for Testing catalog did not match the pinned artifact.');
  }

  const response = await fetchHttp(archiveUrl(pin), { signal: AbortSignal.timeout(300_000), rejectRedirects: true });
  const hash = createHash('sha256');
  let bytes = 0;
  async function* verifiedSource() {
    for await (const chunk of readBounded(response, pin.bytes)) {
      bytes += chunk.byteLength;
      hash.update(chunk);
      yield chunk;
    }
  }
  await pipeline(verifiedSource(), createWriteStream(path, { flags: 'wx', mode: 0o600 }));
  if (bytes !== pin.bytes || hash.digest('hex') !== pin.sha256) {
    throw new Error('Chrome for Testing archive failed pinned size or SHA-256 verification.');
  }
}

export function validatedChromeZipPath(
  name: string,
  mode: number,
  directory: boolean
): string[] {
  const parts = (directory && name.endsWith('/') ? name.slice(0, -1) : name).split('/');
  const type = mode & 0o170000;
  if (parts[0] !== archiveRoot || (parts.length < 2 && !directory) ||
    parts.some(part => !part || part === '.' || part === '..' || /[\\:\x00-\x1f\x7f]/.test(part)) ||
    type !== (directory ? 0o040000 : 0o100000)) {
    throw new Error('Unexpected path or file type in the pinned Chrome for Testing archive.');
  }
  return parts;
}

async function extractVerifiedArchive(archive: string, payload: string): Promise<void> {
  const entries = new AdmZip(archive).getEntries();
  if (entries.length === 0 || entries.length > 600) {
    throw new Error('Unexpected entry count in the pinned Chrome for Testing archive.');
  }
  const seen = new Set<string>();
  let total = 0;
  for (const entry of entries) {
    const mode = (entry.attr >>> 16) & 0xffff;
    const parts = validatedChromeZipPath(entry.rawEntryName.toString('utf8'), mode, entry.isDirectory);
    const relativePath = parts.join('/');
    if (seen.has(relativePath)) throw new Error('Duplicate file in the Chrome for Testing archive.');
    seen.add(relativePath);
    const destination = join(payload, ...parts);
    if (entry.isDirectory) {
      await mkdir(destination, { recursive: true, mode: 0o700 });
    } else {
      const size = entry.header.size;
      if (!Number.isSafeInteger(size) || size < 0 || size > 350 * 1024 * 1024 ||
        (total += size) > 500 * 1024 * 1024) {
        throw new Error('Unexpected unpacked size in the Chrome for Testing archive.');
      }
      await mkdir(join(payload, ...parts.slice(0, -1)), { recursive: true, mode: 0o700 });
      const data = entry.getData();
      if (data.byteLength !== size) throw new Error('Chrome for Testing archive entry has the wrong size.');
      // Keep owner read/execute only, never propagate special permission bits.
      await writeFile(destination, data, { flag: 'wx', mode: mode & 0o111 ? 0o500 : 0o400 });
    }
  }
}

export async function installChromeForTesting(
  version: string,
  home: string
): Promise<LocatedChromeForTesting> {
  const pin = requirePin(version);
  const directory = await providerDir(home, pin, true);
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
      const archive = join(stage, 'chrome.zip');
      const payload = await plainDir(join(stage, 'payload'), true);
      await downloadVerifiedArchive(archive, pin);
      await extractVerifiedArchive(archive, payload);
      await executableIn(payload);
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
