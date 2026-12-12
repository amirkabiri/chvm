import assert from 'node:assert/strict';
import { chmod, link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { verifyExperimentalMacStagePath } from '../src/lib/experimental-mac-stage-path.js';

test('admits only direct files in this private stage', { skip: process.getuid === undefined }, async t => {
  const uid = process.getuid!();
  const parent = await mkdtemp(join(await realpath(tmpdir()), 'chvm-stage-proof-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const stage = join(parent, 'chvm-mac-historical-owned-abcdef');
  const app = join(stage,'chrome-mac','Chromium.app');
  const exe = join(app,'Contents','MacOS','Chromium');
  await mkdir(dirname(exe), { recursive: true, mode: 0o700 });
  await writeFile(exe,'inert fixture',{mode:0o700});
  assert.equal(await verifyExperimentalMacStagePath(parent,app,uid),app);
  await assert.rejects(verifyExperimentalMacStagePath(dirname(parent),app,uid),/outside/);
  await assert.rejects(verifyExperimentalMacStagePath(parent,app,uid+1),/unowned/);
  await chmod(app,0o777);
  await assert.rejects(verifyExperimentalMacStagePath(parent,app,uid),/shared/);
  await chmod(app,0o700);
  await link(exe,join(parent,'linked'));
  await assert.rejects(verifyExperimentalMacStagePath(parent,app,uid),/direct/);
  await rm(join(parent,'linked'));
  const fake = join(parent,'chvm-mac-historical-owned-fedcba');
  await symlink(stage,fake);
  await assert.rejects(verifyExperimentalMacStagePath(parent,join(fake,'chrome-mac','Chromium.app'),uid),/Redirected/);
});
