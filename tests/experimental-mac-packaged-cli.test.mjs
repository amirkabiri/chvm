import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const cli = fileURLToPath(new URL('../dist/cli.cjs', import.meta.url));
const call = (...args) => spawnSync(process.execPath, [cli, ...args], {
  encoding: 'utf8', timeout: 10_000,
  env: { ...process.env, CI: 'true', CHVM_TELEMETRY: 'off' },
});
const options = ['--archive','/no-archive-was-read.zip','--python','/no-python-was-executed'];
test('top-level help hides research, but explicit research help is available', () => {
  for (const args of [[], ['--help'], ['help']]) {
    const result = call(...args);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /^\s+research(?:\s|$)/m);
    assert.match(result.stdout, /^\s+install\|i\s/m);
  }
  const direct = call('research', '--help');
  assert.equal(direct.status, 0, direct.stderr);
  assert.match(direct.stdout, /fetch-mac/);
});

test('the packaged CLI exposes both exact-local trial commands',()=>{
  for (const verb of ['open-mac','stage-mac']) {
    const p = call('research',verb,'--help');
    assert.equal(p.status,0,p.stderr);
    assert.match(p.stdout, /--offline-guest/);
    assert.match(p.stdout, /--archive/);
  }
});
test('open refuses without the disconnected guest declaration before staging',()=>{
  const p = call('research','open-mac','378085',...options);
  assert.equal(p.status,1,p.stderr);
  assert.match(p.stderr,/disconnected disposable macOS guest/);
  assert.equal(p.stdout,'');
});
test('open does not reinterpret unsupported revisions or forward extra flags',()=>{
  const pin = call('research','open-mac','50',...options,'--offline-guest');
  assert.equal(pin.status,1,pin.stderr);
  assert.match(pin.stderr,/only exact revisions/);
  const extra = call('research','open-mac','378085',...options,'--offline-guest','https://example.com/');
  assert.equal(extra.status,1,extra.stderr);
  assert.match(extra.stderr,/too many arguments/i);
});

test('the built CLI resolves representative reviewed milestones before refusing online use', () => {
  for (const selector of ['M50', 'M58', 'M75', 'M91', 'M92', 'M93', 'M114', 'M115', 'M125', 'M126', 'M143', 'M144', 'M159']) {
    const p = call('research', 'open-mac', selector, ...options);
    assert.equal(p.status, 1, p.stderr);
    assert.match(p.stderr, /disconnected disposable macOS guest/);
  }
  for (const selector of ['M49', 'M160', 'M50\n']) {
    const p = call('research', 'open-mac', selector, ...options);
    assert.equal(p.status, 1, p.stderr);
    assert.match(p.stderr, /only exact revisions or M-prefixed milestones/);
  }
});

test('prints only reviewed build identities, without a download', () => {
  const p = call('research', 'mac-builds');
  assert.equal(p.status, 0, p.stderr);
  const output = p.stdout.trim().split('\n');
  assert.equal(output.length, 110);
  assert.deepEqual(output.map(line => line.split('\t')[0]), Array.from({ length: 110 }, (_, i) => `M${i + 50}`));
  assert.match(output[0], /^M50\t50\.0\.2661\.0\tMac\/378085\tx86_64$/);
  assert.match(output.at(-1), /^M159\t159\./);
  const refused = call('research', 'fetch-mac', 'M49', '--directory', '/no-output-exists');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Unknown reviewed/);
});
