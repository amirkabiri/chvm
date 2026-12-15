// Stock disposable Windows x64 runner only. No npm, browser, Sentry, or product wiring.
// Invoke with the #417 preflight: node this-file <fresh RunnerTemp slot> <pinned checkout> <exact normal helper>
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
const [slot, checkout, normal, ...extras] = process.argv.slice(2);
const local = process.env.CHVM_PROOF_KNOWN_LOCAL;
assert.equal(extras.length, 0);
assert.ok([slot, checkout, normal, local, process.env.RUNNER_TEMP, process.env.SystemRoot]
  .every(value => value && path.isAbsolute(value)));
assert.equal(path.dirname(fs.realpathSync.native(slot)).toLowerCase(),
  fs.realpathSync.native(process.env.RUNNER_TEMP).toLowerCase());
const base = path.join(checkout, 'scripts', 'research', 'windows-diagnostics-private-package');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const original = fs.readFileSync(path.join(base, 'helper.cpp'));
const compiler = fs.readFileSync(path.join(base, 'compile.cmd'));
assert.equal(hash(original), '97ac28da0402f6229071609ec9fe923f5d42230c39c309deefbc9030ff80dd13');
assert.ok([
  '66f943df728d0d9f2d7e128b0c575858c46e1530af4e7992e6e2096929927a96',
  '380da3dc96fe910699d317af2089a85f1499074b3dc9c9bc31180e91bea85a81',
].includes(hash(compiler)));
assert.equal(hash(fs.readFileSync(normal)), '52fa9294516e201e997675d68d8fa13eba0a3399f2a6ec99b23e4bb366ce7f6d');

const anchor = '  rewrite(directory.value, 1-last.index, location.owner, frame(last.sequence + 1, updated));\r\n';
const parts = original.toString('utf8').split(anchor);
assert.equal(parts.length, 2, 'one exact post-flush boundary in pinned source');
const crash = path.join(slot, 'post-flush-before-reply');
fs.mkdirSync(crash);
fs.writeFileSync(path.join(crash, 'helper.cpp'), parts.join(anchor +
  '  // Lab fault only: the write/flush completed, but no IPC reply is sent.\r\n' +
  '  TerminateProcess(GetCurrentProcess(), 86);\r\n' +
  '  ExitProcess(87);\r\n'), { flag: 'wx' });
fs.writeFileSync(path.join(crash, 'compile.cmd'), compiler, { flag: 'wx' });
const build = spawnSync(path.join(process.env.SystemRoot, 'System32', 'cmd.exe'),
  ['/d', '/c', 'compile.cmd'], { cwd: crash, env: { ...process.env, CHVM_TEST_SLOT: crash },
    encoding: 'utf8', timeout: 60000, windowsHide: true, shell: false });
assert.ifError(build.error);
assert.equal(build.status, 0, build.stderr || build.stdout);
const interrupted = path.join(crash, 'history-win-x64.exe');
assert.notEqual(hash(fs.readFileSync(interrupted)), hash(fs.readFileSync(normal)));

const store = path.join(fs.realpathSync.native(local), 'chvm-diag-pack-proof-v1');
const leaves = ['lock', 'slot-a', 'slot-b'];
assert.throws(() => fs.lstatSync(store), { code: 'ENOENT' }, 'never operate on pre-existing history');
const row = n => [1, 0, n, 0, 0];
const write = n => Buffer.from([67, 72, 1, 2, ...row(n), 0]);
const read = Buffer.from([67, 72, 1, 1, 0, 0, 0, 0, 0, 0]);
const reply = (...rows) => Buffer.from([67, 72, 1, 0, rows.length,
  ...rows.flatMap(row), ...Array(40 - rows.length * 5).fill(0)]);
function run(executable, frame, status = 0) {
  const p = spawnSync(executable, [], { cwd: crash, input: frame, timeout: 3500,
    maxBuffer: 128, windowsHide: true, shell: false, env: { SystemRoot: process.env.SystemRoot } });
  assert.ifError(p.error);
  assert.equal(p.signal, null);
  assert.equal(p.status, status);
  assert.equal(p.stderr.length, 0);
  return p.stdout;
}
function snapshot() {
  assert.equal(fs.realpathSync.native(store).toLowerCase(), store.toLowerCase());
  assert.deepEqual(fs.readdirSync(store).sort(), leaves);
  return leaves.map(leaf => {
    const file = path.join(store, leaf);
    const stat = fs.lstatSync(file, { bigint: true });
    assert.ok(stat.isFile() && stat.nlink === 1n && stat.ino !== 0n && stat.size <= 256n);
    return { dev: stat.dev, ino: stat.ino, bytes: fs.readFileSync(file) };
  });
}
assert.deepEqual(run(normal, read), reply());
assert.throws(() => fs.lstatSync(store), { code: 'ENOENT' });
assert.deepEqual(run(normal, write(17)), reply());
assert.deepEqual(run(normal, read), reply(17));
const before = snapshot();
assert.equal(run(interrupted, write(29), 86).length, 0, 'flush succeeded without acknowledgement');
const after = snapshot();
assert.deepEqual(after.map(({dev, ino}) => [dev, ino]), before.map(({dev, ino}) => [dev, ino]));
assert.deepEqual(after[0], before[0], 'same writer lock file');
assert.equal(after.slice(1).filter((slot, i) => !slot.bytes.equals(before[i + 1].bytes)).length, 1);
assert.deepEqual(run(normal, read), reply(17, 29), 'fresh original reader finds the completed write once');
assert.deepEqual(snapshot(), after, 'read did not change ACK-unknown state');
assert.deepEqual(run(normal, write(43)), reply(), 'new write can acquire released kernel lock');
assert.deepEqual(run(normal, read), reply(17, 29, 43), 'only new command appended; no retry of 29');
snapshot(); // Exact inventory; the disposable runner owns teardown, not this probe.
console.log('Windows history: flushed write with no reply survived worker termination; fresh read and next independent write passed; fixed slot/lock inventory only.');
