import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { after, test } from 'node:test';

assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
assert.deepEqual(process.argv.slice(2), []);
const uid = process.getuid();
assert.ok(uid > 0 && uid === process.geteuid());
const scratch = realpathSync(process.cwd());
assert.match(basename(scratch), /^chvm-m70-transaction\.[a-zA-Z0-9]{8}$/);
assert.deepEqual(readdirSync(scratch), ['measure-abi']);
const held = [];
after(() => held.splice(0).reverse().forEach(closeSync));
const env = { HOME: scratch, PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const opts = { encoding: 'utf8', env, timeout: 10_000, maxBuffer: 8192 };
execFileSync(join(scratch, 'measure-abi'), [], opts);
const interpreter = '/usr/bin/osascript';
assert.equal(realpathSync(interpreter), interpreter);
execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures',
  '-R=anchor apple', interpreter], opts);
const script = readFileSync(new URL('./transaction.js', import.meta.url), 'utf8');
const actor = execFileSync('/usr/bin/id', ['-un'], opts).trim();
assert.match(actor, /^[a-zA-Z0-9_.-]{1,32}$/);
const stat = p => lstatSync(p, { bigint: true });
const identity = s => [s.dev, s.ino, s.mode, s.uid];
const directory = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
function hold(p) {
  const fd = openSync(p, directory);
  held.push(fd);
  assert.deepEqual(identity(fstatSync(fd, { bigint: true })), identity(stat(p)));
  return fd;
}
function mkdir(p) { mkdirSync(p, { mode: 0o700 }); return p; }
function file(p, data) { writeFileSync(p, data, { mode: 0o600, flag: 'wx' }); return p; }
function snapshot(p) {
  const s = stat(p);
  if (s.isDirectory()) return [identity(s), ...readdirSync(p).sort().map(name => [name, snapshot(join(p, name))])];
  if (s.isSymbolicLink()) return [identity(s)];
  assert.ok(s.isFile());
  return [identity(s), readFileSync(p)];
}

const cases = [
  ['valid', null],
  ['ordinary-acl', 'extended or unknown ACL refused'],
  ['preview-acl', 'extended or unknown ACL refused'],
  ['stage-acl', 'extended or unknown ACL refused'],
  ['held-is-ordinary', 'held preview or stage mismatch'],
  ['wrong-held-stage', 'held preview or stage mismatch'],
  ['aliased-preview', 'fixed member refused: preview'],
  ['missing-receipt', 'fixed member refused: receipt'],
  ['wrong-receipt', 'inert marker mismatch: receipt'],
  ['symlink-receipt', 'fixed member refused: receipt'],
  ['occupied', 'atomic no-replace commit refused'],
];
for (const [label, refusal] of cases) test(label, () => {
  const anchor = mkdir(join(scratch, label));
  const ordinary = mkdir(join(anchor, 'ordinary'));
  file(join(ordinary, 'sentinel'), 'ordinary untouched\n');
  const preview = mkdir(join(anchor, label === 'aliased-preview' ? 'stand-in' : 'preview'));
  if (label === 'aliased-preview') symlinkSync('stand-in', join(anchor, 'preview'));
  const stage = mkdir(join(preview, 'stage-m70'));
  const dest = join(preview, 'chromium-70.0.3538.0-r587811');
  file(join(stage, 'payload'), 'inert-m70\n');
  const receipt = join(stage, 'receipt');
  if (label === 'symlink-receipt') symlinkSync('payload', receipt);
  else if (label !== 'missing-receipt') file(receipt, label === 'wrong-receipt' ? 'r687811\n' : 'r587811\n');
  if (label === 'occupied') file(join(mkdir(dest), 'existing'), 'do not overwrite\n');
  if (label === 'wrong-held-stage') mkdir(join(preview, 'alternate-stage'));
  if (label.endsWith('-acl')) {
    const p = { 'ordinary-acl': ordinary, 'preview-acl': preview, 'stage-acl': stage }[label];
    execFileSync('/bin/chmod', ['+a', 'user:' + actor + ' allow list,search', p], opts);
    assert.equal(stat(p).mode & 0o7777n, 0o700n);
  }
  const before = snapshot(anchor);
  const ordinaryBefore = snapshot(ordinary);
  const stageBefore = snapshot(stage);
  const fds = [hold(anchor), hold(label === 'held-is-ordinary' ? ordinary : preview),
    hold(label === 'wrong-held-stage' ? join(preview, 'alternate-stage') : stage)];
  const r = spawnSync(interpreter, ['-l', 'JavaScript', '-'], {
    ...opts, input: script, stdio: ['pipe', 'pipe', 'pipe', ...fds],
  });
  assert.ifError(r.error);
  assert.equal(r.signal, null);
  if (refusal) {
    assert.equal(r.status, 1);
    assert.equal(r.stdout.trim(), '');
    assert.ok(r.stderr.includes(refusal), 'Unexpected refusal: ' + r.stderr.trim());
    assert.deepEqual(snapshot(anchor), before, 'Refusal wrote a member');
  } else {
    assert.equal(r.status, 0, r.stderr.trim());
    assert.equal(r.stdout.trim(), 'inert M70 pair committed');
    assert.equal(r.stderr.trim(), '');
    assert.throws(() => stat(stage), { code: 'ENOENT' });
    assert.deepEqual(snapshot(dest), stageBefore, 'Committed a different stage identity or payload');
  }
  assert.deepEqual(snapshot(ordinary), ordinaryBefore, 'Ordinary state changed');
});
