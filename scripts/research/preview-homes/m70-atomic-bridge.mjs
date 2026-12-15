import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename } from 'node:path';

assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
const uid = process.getuid();
assert.ok(uid > 0 && uid === process.geteuid());
const scratch = realpathSync(process.cwd());
assert.match(basename(scratch), /^chvm-m70-held\.[A-Za-z0-9]{8}$/);
const [operation, ...digits] = process.argv.slice(2);
assert.ok(operation === 'commit' || operation === 'occupied');
assert.equal(digits.length, 3);
assert.ok(digits.every(s => /^[1-9]\d{0,4}$/.test(s)));
const fds = digits.map(Number);
assert.ok(new Set(fds).size === 3 && fds.every(fd => fd >= 3));
for (const fd of fds) {
  const st = fstatSync(fd, { bigint: true });
  assert.ok(st.isDirectory() && st.uid === BigInt(uid) && (st.mode & 0o7777n) === 0o700n);
}
const env = { HOME: scratch, PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const options = { encoding: 'utf8', env, timeout: 8_000, maxBuffer: 8192 };
const interpreter = '/usr/bin/osascript';
assert.equal(realpathSync(interpreter), interpreter);
execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', '-R=anchor apple', interpreter], options);
const input = readFileSync(new URL('./m70-atomic-transaction.js', import.meta.url));
assert.equal(createHash('sha256').update(input).digest('hex'),
  '091437d839b0adcafdb23193fe37980a08a760c5a34aea041576745ac1cd9158');
const r = spawnSync(interpreter, ['-l', 'JavaScript', '-'], {
  ...options, input, stdio: ['pipe', 'pipe', 'pipe', ...fds],
});
assert.ifError(r.error);
assert.equal(r.signal, null);
if (operation === 'commit') {
  assert.equal(r.status, 0, r.stderr.trim());
  assert.equal(r.stdout.trim(), 'inert M70 pair committed');
  assert.equal(r.stderr, '');
} else {
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.ok(r.stderr.includes('atomic no-replace commit refused'), r.stderr.trim());
}
console.log(operation);
