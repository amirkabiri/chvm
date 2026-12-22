import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename } from 'node:path';

const reasons = [
  ['bulk syscall or cardinality refused','bulk-call'],
  ['bulk wrong returned attrs','bulk-protocol'],
  ['bulk ', 'bulk-record'],
  ['postcommit state uncertain; do not retry', 'postcommit-uncertain'],
  ['member ACL refused', 'member-acl'],
  ['extended or unknown ACL refused', 'root-acl'],
  ['member owner refused', 'member-owner'],
  ['member mode refused', 'member-mode'],
  ['member device refused', 'member-device'],
  ['member inode refused', 'member-inode'],
  ['member metadata refused', 'member-fstatx'],
  ['member name refused', 'member-fstatat'],
  ['member open refused', 'member-open'],
  ['member digest refused', 'member-digest'],
  ['read outside pin', 'member-read'],
  ['digest initialization refused', 'digest-init'],
  ['digest update refused', 'digest-update'],
  ['link target refused', 'link-target'],
  ['held member differs', 'member-identity'],
  ['member changed', 'member-changed'],
  ['fdopendir refused', 'fdopendir'],
  ['errno unavailable', 'errno-pointer'],
  ['directory enumeration error', 'readdir'],
  ['malformed or excess directory record', 'dirent-record'],
  ['malformed directory member', 'dirent-name'],
  ['unexpected or duplicate member', 'dirent-extra'],
  ['missing member', 'dirent-missing'],
  ['invalid ABI bytes', 'abi-bytes'],
  ['invalid ABI length', 'abi-length'],
  ['atomic no-replace commit refused', 'exclusive-rename'],
];
function jxaReason(value) {
  const mode = value.match(/(?:^|[\s:])member mode refused: (file|directory|link) ([01][0-7]{5}) ([01][0-7]{5})(?=$|[\s(])/);
  if (mode && mode[2] !== mode[3]) return 'member-mode:' + mode.slice(1).join(':');
  for (const [marker, code] of reasons) if (value.includes(marker)) return code;
  if (/couldn['’]?t (?:get|find) symbol|symbol.+not found|no such function/i.test(value)) return 'bridge-symbol';
  return null;
}

let phase = 'bridge-input';
function run() {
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
  const options = { encoding: 'utf8', env, timeout: 90_000, maxBuffer: 8192 };
  phase = 'interpreter-path';
  const interpreter = '/usr/bin/osascript';
  assert.equal(realpathSync(interpreter), interpreter);
  phase = 'interpreter-signature';
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', '-R=anchor apple', interpreter], options);
  phase = 'script-digest';
  const input = readFileSync(new URL('./m70-atomic-transaction.js', import.meta.url));
  assert.equal(createHash('sha256').update(input).digest('hex'),
    'ebba35defdaff9dfa3ee9877c7e12347446b96eabbf33d90ff2d774b9212f2b0');
  phase = 'interpreter-spawn';
  const r = spawnSync(interpreter, ['-l', 'JavaScript', '-'], {
    ...options, input, stdio: ['pipe', 'pipe', 'pipe', ...fds, 'pipe'],
  });
  if (r.error) return r.error.code === 'ETIMEDOUT' ? 'timeout' : 'spawn-error';
  if (r.signal) {
    const phases = ["loaded","bulk","bulk-parse","fdopendir","errno","readdir","dirent","digest","link","rename"];
    const last = String(r.output?.[6] ?? '').trimEnd().split(/\r?\n|\\n/).filter(Boolean).at(-1);
    const label = phases.find(value => last === 'phase:' + value) ?? 'no-phase';
    const signal = ['SIGSEGV','SIGBUS','SIGABRT','SIGKILL'].includes(r.signal) ? r.signal.toLowerCase() : 'other';
    return 'interpreter-' + signal + '-' + label;
  }
  phase = jxaReason(r.stderr) ?? 'interpreter-result';
  if (operation === 'commit') {
    assert.equal(r.status, 0, r.stderr.trim());
    assert.equal(r.stdout.trim(), 'inert M70 full tree committed');
    assert.equal(r.stderr, '');
  } else {
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.ok(r.stderr.includes('atomic no-replace commit refused'), r.stderr.trim());
  }
  console.log(operation);
  return null;
}
try {
  const reason = run();
  if (reason) { console.error('bridge:' + reason); process.exitCode = 1; }
} catch {
  console.error('bridge:' + phase);
  process.exitCode = 1;
}
