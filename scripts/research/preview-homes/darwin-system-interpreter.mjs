import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
const uid = process.getuid();
assert.ok(uid > 0 && uid === process.geteuid());
assert.match(basename(process.cwd()), /^chvm-darwin-interpreter\.[A-Za-z0-9]{8}$/);
const home = process.cwd();
const directory = lstatSync(home);
assert.ok(directory.isDirectory() && directory.uid === uid);
assert.equal(directory.mode & 0o7777, 0o700);

const expected = 'chvm-preview-ok';
const different = 'different-bytes';
assert.equal(Buffer.byteLength(expected), Buffer.byteLength(different));
const script = [
  "ObjC.import('Foundation');",
  "const fd = 3;",
  "const handle = $.NSFileHandle.alloc.initWithFileDescriptorCloseOnDealloc(fd, false);",
  "const data = handle.readDataOfLength(16);",
  "const text = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding));",
  "if (text !== 'chvm-preview-ok') throw Error('inert descriptor did not match');",
  "'verified-marker';",
].join('\n') + '\n';

function run(fd) {
  const result = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', '-'], {
    input: script,
    encoding: 'utf8',
    timeout: 8000,
    maxBuffer: 16 * 1024,
    env: { HOME: home, PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    stdio: ['pipe', 'pipe', 'pipe', fd === undefined ? 'ignore' : fd],
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

function openFixture(name, value) {
  writeFileSync(name, value, { flag: 'wx', mode: 0o600 });
  const fd = openSync(name, constants.O_RDONLY | constants.O_NOFOLLOW);
  const st = fstatSync(fd);
  assert.ok(st.isFile() && st.uid === uid && st.nlink === 1);
  assert.equal(st.mode & 0o7777, 0o600);
  return fd;
}

const expectedFd = openFixture('expected', expected);
const wrongFd = openFixture('different', different);
try {
  const positive = run(expectedFd);
  assert.equal(positive.status, 0, positive.stderr.trim());
  assert.equal(positive.stdout.trim(), 'verified-marker');
  assert.equal(positive.stderr, '');
  for (const rejected of [run(wrongFd), run(undefined)]) {
    assert.equal(rejected.status, 1);
    assert.equal(rejected.stdout.includes('verified-marker'), false);
  }
} finally {
  closeSync(expectedFd);
  closeSync(wrongFd);
}
assert.equal(readFileSync('expected', 'utf8'), expected);
assert.equal(readFileSync('different', 'utf8'), different);
console.log('Verified signed built-in runtime read only the inert inherited descriptor; mismatched and absent input refused.');
