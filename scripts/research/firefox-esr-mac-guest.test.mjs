import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareGuestExperiment } from './firefox-esr-mac-guest.mjs';

const lo = { lo0: [{ address: '127.0.0.1', internal: true }, { address: '::1', internal: true }] };
const connected = { ...lo, en0: [{ address: '192.0.2.3', internal: false }] };
const host = { platform: 'darwin', arch: 'arm64', uid: 501, interfaces: () => lo };
const input = { acknowledged: true, archive: '/disposable/Firefox.dmg' };

test('refuses non-guests, unsupported hosts, root, and any non-loopback before staging', async () => {
  let stageCalls = 0;
  const stage = () => { stageCalls++; };
  for (const [candidate, actualHost] of [
    [{ ...input, acknowledged: false }, host],
    [input, { ...host, platform: 'linux' }],
    [input, { ...host, arch: 'x64' }],
    [input, { ...host, uid: 0 }],
    [input, { ...host, interfaces: () => connected }],
    [input, { ...host, interfaces: () => ({ lo0: [] }) }],
    [input, { ...host, interfaces: () => ({ lo0: [{ address: '::1', internal: true }] }) }],
    [input, { ...host, interfaces: () => ({ x0: lo.lo0 }) }],
  ]) {
    await assert.rejects(prepareGuestExperiment(candidate, actualHost, stage), /guest/);
  }
  assert.equal(stageCalls, 0);
});

test('refuses a changed topology on the second check and disposes the private stage', async () => {
  let calls = 0;
  let disposed = 0;
  await assert.rejects(
    prepareGuestExperiment(input, { ...host, interfaces: () => calls++ ? connected : lo },
      async () => ({ version: '153.9.0', dispose: async () => { disposed++; } }),
    ),
    /only loopback/,
  );
  assert.equal(calls, 2);
  assert.equal(disposed, 1);
});

test('prepares a scoped no-execution result, then disposes it', async () => {
  let disposed = 0;
  const result = await prepareGuestExperiment(input, host, async (archive, uid) => {
    assert.equal(archive, input.archive);
    assert.equal(uid, 501);
    return { version: '153.9.0', dispose: async () => { disposed++; } };
  });
  assert.deepEqual(result, { version: '153.9.0', signedCopy: true, browserExecuted: false });
  assert.equal(disposed, 1);
});
