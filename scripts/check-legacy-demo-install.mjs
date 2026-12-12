import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { open, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

const [pkg, home, observedPath] = process.argv.slice(2);
assert.equal(process.argv.length, 5);
assert.ok([pkg, home, observedPath].every(path => isAbsolute(path)));
const revision = '1048383', versionLabel = '108.0.5306.0';
const host = process.platform + '-' + process.arch;
const extension = {
  'darwin-arm64': ['chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'],
  'win32-x64': ['chrome-win', 'chrome.exe'],
};
assert.ok(Object.hasOwn(extension, host), 'Unsupported test host');
const metadata = JSON.parse(await readFile(join(pkg, 'package.json'), 'utf8'));
assert.equal(metadata.name, 'chvm');
assert.equal(metadata.version, '1.16.1');
assert.match(metadata.bin?.chvm ?? '', /^(?:\.\/)?dist\/cli\.cjs$/);
const run = (...args) => execFileSync(process.execPath, [join(pkg, metadata.bin.chvm), ...args], {
  encoding: 'utf8', timeout: 30_000, windowsHide: true,
  env: { ...process.env, CHVM_HOME: home, NO_COLOR: '1' },
});
const registry = JSON.parse(run('ls', '--json'));
assert.ok(registry.available.some(row => row.version === versionLabel &&
  String(row.chromium_main_branch_position) === revision), 'Missing exact catalog row');
const installed = registry.installed[versionLabel];
assert.equal(installed?.revision, revision);
const executable = await realpath(join(installed.path, ...extension[host]));
assert.equal(observedPath, executable);
assert.deepEqual(JSON.parse(run('which', versionLabel, '--json')), {
  schemaVersion: 1, provider: 'chromium-snapshot', versionLabel, revision, executablePath: executable,
});
const beneath = relative(await realpath(join(home, 'installs')), executable);
assert.ok(beneath && beneath !== '..' && !beneath.startsWith('..' + sep) && !isAbsolute(beneath));

if (process.platform === 'darwin') {
  assert.equal(execFileSync('/usr/bin/lipo', ['-archs', executable], { encoding: 'utf8' }).trim(), 'arm64');
} else {
  const file = await open(executable, 'r');
  try {
    const dos = Buffer.alloc(64), pe = Buffer.alloc(6);
    assert.equal((await file.read(dos, 0, dos.length, 0)).bytesRead, dos.length);
    assert.equal(dos.readUInt16LE(0), 0x5a4d, 'Expected DOS header');
    const offset = dos.readUInt32LE(60);
    assert.ok(offset >= 64 && offset <= 1_048_576, 'Unexpected PE header offset');
    assert.equal((await file.read(pe, 0, pe.length, offset)).bytesRead, pe.length);
    assert.equal(pe.readUInt32LE(0), 0x00004550, 'Expected PE header');
    assert.equal(pe.readUInt16LE(4), 0x8664, 'Expected x64 machine type');
  } finally {
    await file.close();
  }
}
console.log(JSON.stringify({ host, packageVersion: metadata.version, revision, versionLabel,
  executableArchitecture: process.arch, launch: 'not attempted' }));
