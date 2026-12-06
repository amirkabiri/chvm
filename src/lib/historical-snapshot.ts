import AdmZip from 'adm-zip';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import {
  lstat, mkdtemp, open, readFile, readdir, realpath, rename, rm, writeFile,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fetchHttp } from './http-transport.js';
import { extractZip } from './installer.js';

const pin = {
  revision: '664998',
  platform: 'Win_x64',
  generation: '1559265393045561',
  bytes: 147359781,
  sha256: '2856c7bbf1a0bf682c772f6d553273dc26ff46d9d8bdf7915f236cb232302da8',
} as const;

const archiveRoot = 'chrome-win';
const installationName = 'chromium-' + pin.revision;
const receiptName = 'historical-research-receipt.json';
const receipt = { schemaVersion: 1, kind: 'isolated-historical-research', ...pin } as const;
const archiveUrl =
  'https://storage.googleapis.com/chromium-browser-snapshots/' +
  pin.platform + '/' + pin.revision + '/chrome-win.zip?generation=' + pin.generation;

function missing(error: unknown): boolean {
  return !!error && (error as NodeJS.ErrnoException).code === 'ENOENT';
}

// Resolve aliases in any existing ancestor, including when the ordinary home
// has not been created. A dangling alias is not a safe disjointness proof.
async function canonicalOrdinaryHome(path: string): Promise<string> {
  try {
    await lstat(path);
  } catch (error) {
    const parent = dirname(path);
    if (!missing(error) || parent === path) throw error;
    return join(await canonicalOrdinaryHome(parent), basename(path));
  }
  return realpath(path);
}

function contains(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return !rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
}

async function researchRoot(directory: string, ordinaryHomes: readonly string[]): Promise<string> {
  if (!isAbsolute(directory) || /[\x00-\x1f\x7f]/.test(directory)) {
    throw new Error('Use an absolute existing directory for isolated historical research.');
  }

  const requested = resolve(directory);
  if (!(await lstat(requested)).isDirectory()) {
    throw new Error('The historical research directory must be a direct directory.');
  }
  const root = await realpath(requested);
  if (relative(root, requested) || /[\x00-\x1f\x7f]/.test(root)) {
    throw new Error('The historical research directory must not use a path alias.');
  }
  if (ordinaryHomes.length === 0 || ordinaryHomes.some(path => !path)) {
    throw new Error('Cannot prove the historical research directory is separate from ordinary chvm storage.');
  }
  for (const path of ordinaryHomes) {
    const ordinary = await canonicalOrdinaryHome(resolve(path));
    if (contains(ordinary, root) || contains(root, ordinary)) {
      throw new Error('The historical research directory must not overlap ordinary chvm storage.');
    }
  }
  return root;
}

async function requireDirectDirectory(path: string): Promise<void> {
  if (!(await lstat(path)).isDirectory() || relative(path, await realpath(path))) {
    throw new Error('Expected a direct directory in the historical research installation.');
  }
}

async function requireDirectFile(path: string) {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || relative(path, await realpath(path))) {
    throw new Error('Expected a direct, unshared file in the historical research installation.');
  }
  return info;
}

async function validateBrowser(payload: string) {
  await requireDirectDirectory(payload);
  const directory = join(payload, archiveRoot);
  await requireDirectDirectory(directory);
  const executable = join(directory, 'chrome.exe');
  const info = await requireDirectFile(executable);
  if (info.size < 90 || info.size > 150 * 1024 * 1024) {
    throw new Error('Unexpected historical chrome.exe size.');
  }
  const file = await open(executable, 'r');
  try {
    const dos = Buffer.alloc(64);
    const header = Buffer.alloc(26);
    if ((await file.read(dos, 0, dos.length, 0)).bytesRead !== dos.length ||
        dos.readUInt16LE(0) !== 0x5a4d) {
      throw new Error('Historical chrome.exe is not a Windows executable.');
    }
    const offset = dos.readUInt32LE(0x3c);
    if (offset < dos.length || offset > info.size - header.length ||
        (await file.read(header, 0, header.length, offset)).bytesRead !== header.length ||
        header.readUInt32LE(0) !== 0x00004550 ||
        header.readUInt16LE(4) !== 0x8664 ||
        header.readUInt16LE(20) < 2 ||
        (header.readUInt16LE(22) & 0x2002) !== 0x0002 ||
        header.readUInt16LE(24) !== 0x020b) {
      throw new Error('Historical chrome.exe is not an AMD64 Windows executable.');
    }
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of file.createReadStream({ start: 0, end: info.size - 1, autoClose: false })) {
      bytes += chunk.byteLength;
      hash.update(chunk);
    }
    if (bytes !== info.size || (await file.stat()).size !== info.size) {
      throw new Error('Historical chrome.exe changed during verification.');
    }
    return { executable, executableSha256: hash.digest('hex') };
  } finally {
    await file.close();
  }
}

type ArchiveIdentity = { generation: string; bytes: number; sha256: string };

/** Verify a complete stream before any consumer is allowed to extract it. */
export async function writeVerifiedHistoricalArchive(
  response: Response,
  destination: string,
  expected: ArchiveIdentity
): Promise<void> {
  const contentLength = response.headers.get('content-length');
  if (response.status !== 200 || !response.body ||
      response.headers.get('x-goog-generation') !== expected.generation ||
      (contentLength !== null && contentLength !== String(expected.bytes))) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Historical archive response did not match the pinned generation and size.');
  }
  const reader = response.body.getReader();
  const hash = createHash('sha256');
  let bytes = 0;
  async function* verifiedSource() {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > expected.bytes) throw new Error('Historical archive exceeded its pinned size.');
      hash.update(next.value);
      yield next.value;
    }
    if (bytes !== expected.bytes || hash.digest('hex') !== expected.sha256) {
      throw new Error('Historical archive failed pinned size or SHA-256 verification.');
    }
  }
  try {
    await pipeline(verifiedSource(), createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// The shared extractor sees only this authenticated archive. Validate even
// its layout first, using original names and Windows path/collision rules.
async function extractVerifiedArchive(path: string, payload: string): Promise<void> {
  const entries = new AdmZip(path).getEntries();
  if (entries.length === 0 || entries.length > 128) {
    throw new Error('Unexpected entry count in the historical archive.');
  }
  const seen = new Set<string>();
  let bytes = 0;
  for (const entry of entries) {
    const raw = entry.rawEntryName.toString('utf8');
    const name = entry.isDirectory && raw.endsWith('/') ? raw.slice(0, -1) : raw;
    const parts = name.split('/');
    if (entry.entryName !== raw || !/^[ -~]+$/.test(raw) ||
        parts[0] !== archiveRoot || (!entry.isDirectory && parts.length < 2) ||
        parts.some(part => !part || /[\\<>:"|?*\x00-\x1f\x7f]/.test(part) || /[ .]$/.test(part) ||
          /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)) ||
        (entry.attr >>> 16) !== 0 || seen.has(name.toLowerCase())) {
      throw new Error('Unexpected path or file type in the historical archive.');
    }
    seen.add(name.toLowerCase());
    const size = entry.header.size;
    if (!Number.isSafeInteger(size) || size < 0 || size > 150 * 1024 * 1024 ||
        (bytes += size) > 400 * 1024 * 1024) {
      throw new Error('Unexpected expanded size in the historical archive.');
    }
  }
  await extractZip(path, payload);
}

export async function installHistoricalSnapshot(
  directory: string,
  ordinaryHomes: readonly string[]
): Promise<string> {
  const root = await researchRoot(directory, ordinaryHomes);
  if ((await readdir(root)).length) throw new Error('The historical research directory must be empty.');
  const stage = await mkdtemp(join(root, '.historical-'));
  try {
    const archive = join(stage, 'archive.zip');
    const payload = join(stage, 'payload');
    const response = await fetchHttp(archiveUrl, {
      signal: AbortSignal.timeout(300_000),
      rejectRedirects: true,
    });
    await writeVerifiedHistoricalArchive(response, archive, pin);
    await extractVerifiedArchive(archive, payload);
    const { executableSha256 } = await validateBrowser(payload);
    await writeFile(join(payload, receiptName), JSON.stringify({ ...receipt, executableSha256 }),
      { flag: 'wx', mode: 0o600 });
    await researchRoot(root, ordinaryHomes);
    const children = await readdir(root);
    if (children.length !== 1 || children[0] !== basename(stage)) {
      throw new Error('The historical research directory changed during installation.');
    }
    const installation = join(root, installationName);
    await rename(payload, installation);
    return join(installation, archiveRoot, 'chrome.exe');
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}

export async function locateHistoricalSnapshot(
  directory: string,
  ordinaryHomes: readonly string[]
): Promise<string> {
  const root = await researchRoot(directory, ordinaryHomes);
  const installation = join(root, installationName);
  await requireDirectDirectory(installation);
  const marker = join(installation, receiptName);
  const info = await requireDirectFile(marker);
  if (info.size > 4096) throw new Error('The historical research receipt is invalid.');
  const actual = await readFile(marker, 'utf8');
  const { executable, executableSha256 } = await validateBrowser(installation);
  if (actual !== JSON.stringify({ ...receipt, executableSha256 })) {
    throw new Error('The historical research receipt did not match its pinned artifact and executable.');
  }
  return executable;
}
