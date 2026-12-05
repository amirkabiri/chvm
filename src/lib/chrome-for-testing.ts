import AdmZip from 'adm-zip';
import lockfile from 'proper-lockfile';
import { createHash } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, open, readFile, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fetchHttp } from './http-transport.js';

export const chromeForTestingProvider = 'chrome-for-testing' as const;
const versionPin = '158.0.8127.107';
const revisionPin = '1727472';
const receiptName = 'verified-artifact.json';
const macApp = 'Google Chrome for Testing.app';
const framework = 'Google Chrome for Testing Framework';
const frameworkDir = 'chrome-mac-arm64/' + macApp + '/Contents/Frameworks/' + framework + '.framework';

type ChromePlatform = 'linux64' | 'mac-arm64';
interface ChromePin {
  platform: ChromePlatform;
  archiveRoot: string;
  bytes: number;
  sha256: string;
  maxEntries: number;
  executable: readonly string[];
  bundle?: string;
  links: Readonly<Record<string, string>>;
}

const pins: Record<ChromePlatform, ChromePin> = {
  linux64: {
    platform: 'linux64',
    archiveRoot: 'chrome-linux64',
    bytes: 208_053_173,
    sha256: '6cd5523dce2a8fe69e1578f36602afcee2ddda3d89ca8030abe25d60929353f7',
    maxEntries: 600,
    executable: ['chrome'],
    links: {},
  },
  'mac-arm64': {
    platform: 'mac-arm64',
    archiveRoot: 'chrome-mac-arm64',
    bytes: 200_359_156,
    sha256: 'e4d6b2ed13ff288fc7500bb6e7398a20c173e74457f8514c0fb930811952f300',
    maxEntries: 800,
    executable: [macApp, 'Contents', 'MacOS', 'Google Chrome for Testing'],
    bundle: macApp,
    // Only the five exact links in this pin, not arbitrary archive symlinks.
    links: {
      [frameworkDir + '/Versions/Current']: versionPin,
      [frameworkDir + '/Resources']: 'Versions/Current/Resources',
      [frameworkDir + '/Libraries']: 'Versions/Current/Libraries',
      [frameworkDir + '/Helpers']: 'Versions/Current/Helpers',
      [frameworkDir + '/' + framework]: 'Versions/Current/' + framework,
    },
  },
};

const catalogUrl = 'https://googlechromelabs.github.io/chrome-for-testing/' + versionPin + '.json';

function archiveUrl(pin: ChromePin): string {
  return 'https://storage.googleapis.com/chrome-for-testing-public/' +
    versionPin + '/' + pin.platform + '/' + pin.archiveRoot + '.zip';
}

function receiptFor(pin: ChromePin) {
  return {
    schemaVersion: 1,
    provider: chromeForTestingProvider,
    version: versionPin,
    revision: revisionPin,
    platform: pin.platform,
    sha256: pin.sha256,
  } as const;
}

interface LocatedChromeForTesting {
  schemaVersion: 1;
  provider: typeof chromeForTestingProvider;
  versionLabel: string;
  revision: string;
  executablePath: string;
}

function requirePin(version: string): ChromePin {
  const pin = process.platform === 'linux' && process.arch === 'x64' ? pins.linux64 :
    process.platform === 'darwin' && process.arch === 'arm64' ? pins['mac-arm64'] : undefined;
  if (!pin) {
    throw new Error('The Chrome for Testing preview only supports Linux x64 and macOS ARM64.');
  }
  if (version !== versionPin) {
    throw new Error('The Chrome for Testing preview requires exact version ' + versionPin + '.');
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

async function providerDir(home: string, pin: ChromePin, create = false): Promise<string> {
  if (create) await mkdir(home, { recursive: true, mode: 0o700 });
  const root = await realpath(home);
  const providers = await plainDir(join(root, 'providers'), create);
  const provider = await plainDir(join(providers, chromeForTestingProvider), create);
  return plainDir(join(provider, pin.platform), create);
}

async function executableIn(installation: string, pin: ChromePin): Promise<string> {
  let directory = await plainDir(join(installation, pin.archiveRoot));
  for (const part of pin.executable.slice(0, -1)) {
    directory = await plainDir(join(directory, part));
  }
  const executable = join(directory, pin.executable[pin.executable.length - 1]);
  const info = await lstat(executable);
  if (!info.isFile() || (info.mode & 0o111) === 0 || /[\r\n]/.test(executable)) {
    throw new Error('Chrome for Testing is not a regular executable file.');
  }
  await access(executable, constants.X_OK);
  const file = await open(executable, 'r');
  try {
    const header = Buffer.alloc(20);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    const architectureMatches = pin.platform === 'linux64'
      ? header.readUInt32BE(0) === 0x7f454c46 && header[4] === 2 &&
        header[5] === 1 && header.readUInt16LE(18) === 0x3e
      : header.readUInt32LE(0) === 0xfeedfacf && header.readUInt32LE(4) === 0x0100000c;
    if (bytesRead !== header.length || !architectureMatches) {
      throw new Error('The Chrome for Testing executable does not match the pinned architecture.');
    }
  } finally {
    await file.close();
  }
  return executable;
}

function inside(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return Boolean(path) && !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
}

async function verifyFrameworkLinks(installation: string, pin: ChromePin): Promise<void> {
  if (!pin.bundle) return;
  const root = await plainDir(join(installation, pin.archiveRoot));
  const bundle = await realpath(await plainDir(join(root, pin.bundle)));
  for (const [path, target] of Object.entries(pin.links)) {
    const link = join(installation, ...path.split('/'));
    if (!inside(bundle, await realpath(dirname(link))) ||
      await readlink(link) !== target || !inside(bundle, await realpath(link))) {
      throw new Error('Chrome for Testing framework link is invalid or outside its bundle.');
    }
  }
}

async function readLocation(installation: string, pin: ChromePin): Promise<LocatedChromeForTesting> {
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
  await verifyFrameworkLinks(installation, pin);
  return {
    schemaVersion: 1,
    provider: chromeForTestingProvider,
    versionLabel: versionPin,
    revision: revisionPin,
    executablePath: await executableIn(installation, pin),
  };
}

export async function findChromeForTesting(
  version: string,
  home: string
): Promise<LocatedChromeForTesting> {
  const pin = requirePin(version);
  try {
    return await readLocation(join(await providerDir(home, pin), versionPin), pin);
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

function matchesPinnedCatalog(value: unknown, pin: ChromePin): boolean {
  if (!isObject(value) || value.version !== versionPin || value.revision !== revisionPin ||
    !isObject(value.downloads) || !Array.isArray(value.downloads.chrome)) return false;
  const candidates = value.downloads.chrome.filter(row => isObject(row) && row.platform === pin.platform);
  return candidates.length === 1 && candidates[0].url === archiveUrl(pin);
}

async function downloadVerifiedArchive(path: string, pin: ChromePin): Promise<void> {
  const catalog = await fetchHttp(catalogUrl, { signal: AbortSignal.timeout(20_000), rejectRedirects: true });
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
  directory: boolean,
  platform: ChromePlatform = 'linux64'
): string[] {
  const pin = pins[platform];
  const parts = (directory && name.endsWith('/') ? name.slice(0, -1) : name).split('/');
  const type = mode & 0o170000;
  const isPinnedLink = !directory && Object.hasOwn(pin.links, parts.join('/'));
  const expected = isPinnedLink ? 0o120000 : directory ? 0o040000 : 0o100000;
  if (parts[0] !== pin.archiveRoot || (parts.length < 2 && !directory) ||
    parts.some(part => !part || part === '.' || part === '..' || /[\\:\x00-\x1f\x7f]/.test(part)) ||
    type !== expected) {
    throw new Error('Unexpected path or file type in the pinned Chrome for Testing archive.');
  }
  return parts;
}

export function verifiedChromeZipLinkTarget(
  name: string,
  target: string,
  platform: ChromePlatform
): string {
  const links = pins[platform].links;
  if (!Object.hasOwn(links, name) || links[name] !== target) {
    throw new Error('Unexpected target for the pinned Chrome for Testing framework link.');
  }
  return target;
}

async function extractVerifiedArchive(archive: string, payload: string, pin: ChromePin): Promise<void> {
  const entries = new AdmZip(archive).getEntries();
  if (entries.length === 0 || entries.length > pin.maxEntries) {
    throw new Error('Unexpected entry count in the pinned Chrome for Testing archive.');
  }
  const seen = new Set<string>();
  const links: Array<{ destination: string; target: string }> = [];
  let total = 0;
  for (const entry of entries) {
    const mode = (entry.attr >>> 16) & 0xffff;
    const parts = validatedChromeZipPath(entry.rawEntryName.toString('utf8'), mode, entry.isDirectory, pin.platform);
    const relativePath = parts.join('/');
    if (seen.has(relativePath)) throw new Error('Duplicate file in the Chrome for Testing archive.');
    seen.add(relativePath);
    const destination = join(payload, ...parts);
    if (entry.isDirectory) {
      await mkdir(destination, { recursive: true, mode: 0o700 });
      continue;
    }
    const size = entry.header.size;
    if (!Number.isSafeInteger(size) || size < 0 || size > 350 * 1024 * 1024 ||
      (total += size) > 500 * 1024 * 1024) {
      throw new Error('Unexpected unpacked size in the Chrome for Testing archive.');
    }
    const isLink = (mode & 0o170000) === 0o120000;
    if (isLink && size > 255) throw new Error('Unexpected framework link length.');
    const data = entry.getData();
    if (data.byteLength !== size) throw new Error('Chrome for Testing archive entry has the wrong size.');
    if (isLink) {
      const target = verifiedChromeZipLinkTarget(relativePath, data.toString('utf8'), pin.platform);
      const bundle = join(payload, pin.archiveRoot, pin.bundle!);
      if (isAbsolute(target) || !inside(bundle, destination) ||
        !inside(bundle, resolve(dirname(destination), target))) {
        throw new Error('Refusing a Chrome for Testing framework link outside its bundle.');
      }
      links.push({ destination, target });
      continue;
    }
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    // Keep owner read/execute only, never propagate special permission bits.
    await writeFile(destination, data, { flag: 'wx', mode: mode & 0o111 ? 0o500 : 0o400 });
  }
  if (links.length !== Object.keys(pin.links).length) {
    throw new Error('The pinned Chrome for Testing archive is missing a required framework link.');
  }
  // No archive file writes after links are created. Their exact aliases must
  // resolve within this staged bundle before it is ever promoted.
  for (const { destination, target } of links) {
    await symlink(target, destination);
  }
  await verifyFrameworkLinks(payload, pin);
}

export async function installChromeForTesting(
  version: string,
  home: string
): Promise<LocatedChromeForTesting> {
  const pin = requirePin(version);
  const directory = await providerDir(home, pin, true);
  const installation = join(directory, versionPin);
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
