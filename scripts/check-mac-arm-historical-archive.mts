import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { createCrc32c } from '../src/lib/crc32c.js';

// Read-only research: this does not install, launch, or activate Chromium.
const arm92 = {
  bytes: 116_242_173,
  crc32c: 'FIMJiQ==',
  sha256: 'f0f2d79c2dc6ae7957ee4ffff2b4ffc3dccdcfef7e3df0cedef12755167d9ef1',
  generation: '1620872122031953',
  object: 'Mac_Arm/882387/chrome-mac.zip',
  declaredVersion: '92.0.4506.0',
  architecture: 'arm64',
  extraBinaries: [],
} as const;
const intel50 = {
  bytes: 87_036_631,
  crc32c: 'NShngg==',
  sha256: 'd5c13c6a4da0c66eeb970db4769dcf277e14c74d57e4231046f5bfe9dc6b8ec5',
  generation: '1456541813557000',
  object: 'Mac/378085/chrome-mac.zip',
  declaredVersion: '50.0.2661.0',
  architecture: 'x86_64',
  extraBinaries: [
    { label: 'framework', name: 'Versions/50.0.2661.0/Chromium Framework.framework/Chromium Framework', bytes: 214_324_048 },
    { label: 'helper', name: 'Versions/50.0.2661.0/Chromium Helper.app/Contents/MacOS/Chromium Helper', bytes: 9_756 },
  ],
} as const;
const bundle = 'chrome-mac/Chromium.app/Contents';

function regularMember(zip: AdmZip, name: string, limit: number): Buffer {
  const matches = zip.getEntries().filter(entry => entry.entryName === name);
  const [entry] = matches;
  assert.ok(entry && matches.length === 1 && !entry.isDirectory,
    'The pinned archive must contain exactly one required file');
  assert.equal((entry.attr >>> 16) & 0o170000, 0o100000,
    'The required member is not a regular file');
  assert.ok(Number.isSafeInteger(entry.header.size) && entry.header.size > 0 && entry.header.size <= limit,
    'Unexpected required member size');
  const content = entry.getData();
  assert.equal(content.length, entry.header.size);
  return content;
}

assert.equal(process.platform, 'darwin', 'The inspection requires macOS');
assert.equal(process.arch, 'arm64', 'The inspection requires native Apple Silicon Node');
assert.notEqual(process.getuid?.(), 0, 'The inspection needs a non-root runner');
const archive = process.argv[2];
const candidate = process.argv[3] ?? 'arm92';
assert.ok(archive && process.argv.length <= 4 && (candidate === 'arm92' || candidate === 'intel50'),
  'Pass a local pinned archive and optionally arm92 or intel50');
const pin = candidate === 'arm92' ? arm92 : intel50;
const archiveFile = await lstat(archive);
assert.ok(archiveFile.isFile(), 'The archive must be a direct regular file');
assert.equal(archiveFile.size, pin.bytes, 'Archive length mismatch');

const crc = createCrc32c();
const sha = createHash('sha256');
for await (const chunk of createReadStream(archive)) {
  crc.update(chunk);
  sha.update(chunk);
}
assert.equal(crc.digestBase64(), pin.crc32c, 'Archive CRC32C mismatch');
assert.equal(sha.digest('hex'), pin.sha256, 'Archive SHA-256 mismatch');

const zip = new AdmZip(archive);
const binary = regularMember(zip, bundle + '/MacOS/Chromium', 16 * 1024 * 1024);
const plist = regularMember(zip, bundle + '/Info.plist', 64 * 1024);
const work = await mkdtemp(join(tmpdir(), 'chvm-mac-archive-inspect-'));
try {
  // Fixed private filenames, not ZIP entry paths. Never set an executable bit.
  const binaryPath = join(work, 'mach-o.bytes');
  const plistPath = join(work, 'bundle.plist');
  await writeFile(binaryPath, binary, { flag: 'wx', mode: 0o600 });
  await writeFile(plistPath, plist, { flag: 'wx', mode: 0o600 });
  const archs = execFileSync('/usr/bin/lipo', ['-archs', binaryPath], {
    encoding: 'utf8', timeout: 10_000,
  }).trim().split(/\s+/);
  assert.deepEqual(archs, [pin.architecture], 'Unexpected main executable architecture');
  const additionalArchitectures: Record<string, string[]> = {};
  for (const member of pin.extraBinaries) {
    const path = join(work, member.label + '.bytes');
    const content = regularMember(zip, bundle + '/' + member.name, member.bytes);
    assert.equal(content.length, member.bytes, 'Unexpected pinned binary size');
    await writeFile(path, content, { flag: 'wx', mode: 0o600 });
    const observed = execFileSync('/usr/bin/lipo', ['-archs', path], {
      encoding: 'utf8', timeout: 10_000,
    }).trim().split(/\s+/);
    assert.deepEqual(observed, [pin.architecture], 'Unexpected extra executable architecture');
    additionalArchitectures[member.label] = observed;
  }
  const readPlist = (key: string) => execFileSync('/usr/bin/plutil',
    ['-extract', key, 'raw', '-o', '-', plistPath], {
      encoding: 'utf8', timeout: 10_000,
    }).trim();

  assert.equal(readPlist('CFBundleExecutable'), 'Chromium');
  assert.equal(readPlist('CFBundleIdentifier'), 'org.chromium.Chromium');
  const bundleVersion = readPlist('CFBundleShortVersionString');
  assert.equal(bundleVersion, pin.declaredVersion);
  console.log(JSON.stringify({
    ...pin, architecture: archs, additionalArchitectures, bundleVersion,
    declaredMinimumSystemVersion: readPlist('LSMinimumSystemVersion'),
    fullBundleExtracted: false, browserExecuted: false, runtimeEgressVerified: false,
  }));
} finally {
  await rm(work, { recursive: true, force: true });
}
