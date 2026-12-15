import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { realpathSync } from 'node:fs';
import { basename } from 'node:path';

assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
assert.deepEqual(process.argv.slice(2), []);
assert.ok(process.getuid() > 0 && process.getuid() === process.geteuid());
const scratch = realpathSync(process.cwd());
assert.match(basename(scratch), /^chvm-m70-loaded\.[a-zA-Z0-9]{8}$/);
const env = { HOME: scratch, PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const codesign = '/usr/bin/codesign';
const shell = '/usr/bin/osascript';
const control = '/bin/cat';
const want = 'anchor apple and identifier "com.apple.osascript"';
const wrong = 'anchor apple and identifier "com.apple.chvm-fixture-does-not-exist"';
const payload = Buffer.from('"Verified interpreter produced this inert text";\n', 'utf8');

for (const p of [codesign, shell, control]) assert.equal(realpathSync(p), p);
function inspect(target, requirement, onDisk = false) {
  const args = onDisk ? ['--verify', '--strict', '--all-architectures'] : ['--verify'];
  const r = spawnSync(codesign, [...args, '-R=' + requirement, target], {
    shell: false, env, cwd: scratch, timeout: 5000, maxBuffer: 4096, encoding: 'utf8',
  });
  assert.ifError(r.error);
  assert.equal(r.signal, null);
  assert.ok(r.status === 0 || r.status === 3, 'unrecognized signature verifier exit status');
  return r;
}
assert.equal(inspect(codesign, 'anchor apple', true).status, 0);
assert.equal(inspect(shell, want, true).status, 0);
assert.equal(inspect(control, 'anchor apple', true).status, 0);

async function trial(command, args, requirement, admitted) {
  const child = spawn(command, args, { shell: false, env, cwd: scratch, stdio: ['pipe', 'pipe', 'pipe'] });
  const closed = once(child, 'close');
  void closed.catch(() => undefined);
  const output = [Buffer.alloc(0), Buffer.alloc(0)];
  const bound = (index, data) => {
    if (output[index].length + data.length > 8192) child.kill('SIGKILL');
    else output[index] = Buffer.concat([output[index], data]);
  };
  child.stdout.on('data', data => bound(0, data));
  child.stderr.on('data', data => bound(1, data));
  let stdinError = false;
  child.stdin.on('error', () => { stdinError = true; });
  // No script, path arguments, file-descriptor authority, or writable resource is handed over yet.
  const deadline = setTimeout(() => child.kill('SIGKILL'), 8000);
  try {
    await once(child, 'spawn');
    assert.ok(Number.isSafeInteger(child.pid) && child.pid > 0);
    process.kill(child.pid, 0);
    const check = inspect(String(child.pid), requirement);
    process.kill(child.pid, 0);
    assert.equal(child.exitCode, null);
    assert.equal(child.signalCode, null);
    assert.equal(output[0].length, 0);
    assert.equal(check.status, admitted ? 0 : 3, check.stderr.trim());
    if (admitted) child.stdin.end(payload);
    else {
      assert.match(check.stderr, /requirement/i);
      // Keep stdin empty and terminate the exact refused child; do not send a negative payload.
      assert.equal(child.kill('SIGKILL'), true);
    }
    const [status, signal] = await closed;
    assert.equal(stdinError, false);
    if (admitted) {
      assert.deepEqual([status, signal], [0, null]);
      assert.equal(output[0].toString('utf8').trim(), 'Verified interpreter produced this inert text');
      assert.equal(output[1].length, 0);
    } else {
      assert.deepEqual([status, signal], [null, 'SIGKILL']);
      assert.equal(output[0].length, 0);
    }
  } finally {
    clearTimeout(deadline);
    child.stdin.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed.catch(() => undefined);
  }
}

await trial(shell, ['-l', 'JavaScript', '-'], want, true);
await trial(shell, ['-l', 'JavaScript', '-'], wrong, false);
// A different Apple-signed live image must not satisfy the interpreter requirement.
await trial(control, [], want, false);
console.log('Live Apple interpreter identity verified before stdin delivery; wrong identifier and other signed image received no input.');
