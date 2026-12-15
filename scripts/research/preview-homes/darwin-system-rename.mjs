import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, rmdirSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
const uid = process.getuid();
assert.ok(uid > 0 && uid === process.geteuid());
const root = process.cwd();
assert.match(basename(root), /^chvm-darwin-rename\.[A-Za-z0-9]{8}$/);

function privateDir(path) {
  const st = lstatSync(path);
  assert.ok(st.isDirectory() && st.uid === uid);
  assert.equal(st.mode & 0o7777, 0o700);
  return st;
}
function isSame(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}
const top = privateDir(root);
for (const path of ['ordinary', 'preview', 'wrong-parent', 'preview/staged', 'preview/published']) {
  mkdirSync(path, { mode: 0o700 });
  assert.equal(privateDir(path).dev, top.dev);
}
const previewIdentity = privateDir('preview');
const stagedIdentity = privateDir('preview/staged');
const occupiedIdentity = privateDir('preview/published');
const ordinaryIdentity = privateDir('ordinary');
writeFileSync('ordinary/sentinel', 'ordinary untouched', { flag: 'wx', mode: 0o600 });
writeFileSync('preview/staged/payload', 'fixed inert payload', { flag: 'wx', mode: 0o600 });
writeFileSync('preview/staged/receipt', 'fixed inert receipt', { flag: 'wx', mode: 0o600 });

// Fixed Darwin ABI: RENAME_EXCL is 0x00000004 in Apple's sys/stdio.h.
// There is no request-supplied executable, symbol, flag, path or script.
const script = [
  "ObjC.import('Foundation');",
  "ObjC.bindFunction('renameatx_np', ['int', ['int', 'char *', 'int', 'char *', 'unsigned int']]);",
  "const result = $.renameatx_np(3, 'staged', 3, 'published', 4);",
  "if (result !== 0) throw Error('inert rename refused');",
  "'inert pair renamed';",
].join('\n') + '\n';

function run(fd) {
  const r = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', '-'], {
    input: script,
    encoding: 'utf8',
    timeout: 8000,
    maxBuffer: 16 * 1024,
    env: { HOME: root, PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    stdio: ['pipe', 'pipe', 'pipe', fd === undefined ? 'ignore' : fd],
  });
  assert.ifError(r.error);
  assert.equal(r.signal, null);
  return r;
}
function refused(r) {
  assert.equal(r.status, 1, r.stderr.trim());
  assert.ok(r.stderr.includes('inert rename refused'), r.stderr.trim());
  assert.equal(r.stdout.includes('inert pair renamed'), false);
}

const preview = openSync('preview', constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
const wrongParent = openSync('wrong-parent', constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
try {
  assert.ok(isSame(fstatSync(preview), previewIdentity));
  assert.ok(!isSame(fstatSync(wrongParent), previewIdentity));
  refused(run(wrongParent));
  refused(run(undefined));
  refused(run(preview));
  assert.ok(isSame(privateDir('preview/published'), occupiedIdentity));
  assert.ok(isSame(privateDir('preview/staged'), stagedIdentity));
  assert.deepEqual(readdirSync('preview/published'), []);
  assert.deepEqual(readdirSync('wrong-parent'), []);
  // Remove only the exact synthetic empty control; real destinations are never removed.
  rmdirSync('preview/published');
  const r = run(preview);
  assert.equal(r.status, 0, r.stderr.trim());
  assert.equal(r.stdout.trim(), 'inert pair renamed');
  assert.ok(isSame(privateDir('preview'), previewIdentity));
  assert.ok(isSame(privateDir('preview/published'), stagedIdentity));
  assert.deepEqual(readdirSync('preview'), ['published']);
  assert.equal(readFileSync('preview/published/payload', 'utf8'), 'fixed inert payload');
  assert.equal(readFileSync('preview/published/receipt', 'utf8'), 'fixed inert receipt');
  assert.ok(isSame(privateDir('ordinary'), ordinaryIdentity));
  assert.equal(readFileSync('ordinary/sentinel', 'utf8'), 'ordinary untouched');
} finally {
  closeSync(preview);
  closeSync(wrongParent);
}
console.log('Apple-signed interpreter renamed the exact inert pair without replacement; empty/wrong descriptor and occupied destination refused.');
