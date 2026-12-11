import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { dispatchOwnedMacTrial } from '../src/lib/experimental-mac-launch.js';

async function fixture(t: TestContext) {
  const uid = process.getuid!();
  const parent = await mkdtemp(join(await realpath(tmpdir()), 'chvm-managed-launch-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const bundle = join(parent,'chvm-mac-historical-owned-abcdef','chrome-mac','Chromium.app');
  const exe = join(bundle,'Contents','MacOS','Chromium');
  await mkdir(dirname(exe), { recursive: true, mode: 0o700 });
  await writeFile(exe, 'inert fixture', { mode: 0o700 });
  const dispatched: Array<[string,string[]]> = [];
  const trial = {
    offlineGuest: true, nativeAppleSilicon: true,
    addresses: () => [{ internal: true, address: '127.0.0.1' }],
    canRunTranslated: async () => true,
    async dispatch(file: string, args: string[]) { dispatched.push([file,args]); },
  };
  return { stage: { parent, bundle }, uid, trial, dispatched };
}
const skip = process.getuid === undefined;
test('uses distinct private GUI profiles and records dispatch, not browser success', { skip }, async t => {
  const { stage, uid, trial, dispatched } = await fixture(t);
  const a = await dispatchOwnedMacTrial(stage, '378085', uid, trial);
  const b = await dispatchOwnedMacTrial(stage, '378085', uid, trial);
  assert.equal(a.result, 'dispatch-only');
  assert.notEqual(a.profile, b.profile);
  assert.equal((await lstat(a.profile)).mode & 0o777, 0o700);
  assert.deepEqual(dispatched[0], ['/usr/bin/open', [
    '-n','-a',stage.bundle,'--args',`--user-data-dir=${a.profile}`,'about:blank',
  ]]);
});
test('requires actual translation check for Intel only', { skip }, async t => {
  const { stage, uid, trial, dispatched } = await fixture(t);
  trial.canRunTranslated = async () => false;
  await assert.rejects(dispatchOwnedMacTrial(stage, '378085', uid, trial), /Rosetta/);
  await assert.rejects(dispatchOwnedMacTrial(stage, '870776', uid, trial), /Rosetta/);
  await assert.rejects(dispatchOwnedMacTrial(stage, 'M92', uid, trial), /exact revision/);
  assert.equal(dispatched.length, 0);
  assert.equal((await dispatchOwnedMacTrial(stage, '882387', uid, trial)).result, 'dispatch-only');
  assert.equal((await dispatchOwnedMacTrial(stage, '1552476', uid, trial)).result, 'dispatch-only');
});
test('disconnect must hold before dispatch and wrong app path never launches', { skip }, async t => {
  const { stage, uid, trial, dispatched } = await fixture(t);
  let reads = 0;
  trial.addresses = () => ++reads > 1 ? [{ internal: false, address: '10.0.0.2' }] :
    [{ internal: true, address: '127.0.0.1' }];
  await assert.rejects(dispatchOwnedMacTrial(stage, '882387', uid, trial), /virtual network/);
  assert.equal(dispatched.length, 0);
  trial.addresses = () => [{ internal: true, address: '::1' }];
  await assert.rejects(dispatchOwnedMacTrial({ ...stage, bundle: '/Applications/Chromium.app' }, '882387', uid, trial), /outside/);
  assert.equal(dispatched.length, 0);
});
