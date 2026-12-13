import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstat, mkdir, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { ensureChvmDir, readInstalledRegistry, writeInstalledVersions } from '../../../src/lib/storage.js';
import { withLock } from '../../../src/lib/lock.js';

const [root, driver] = process.argv.slice(2);
assert.equal(process.argv.length, 4);
assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
assert.equal(relative(root, await realpath(root)), '');
assert.deepEqual(await readdir(root), [], 'Requires a fresh fixture root.');

function inspect(phase: 'DuringLock' | 'Final') {
  // Check while the production lock exists, and separately after it is released.
  const r = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', driver, '-Phase', phase, '-Root', root], {
    encoding: 'utf8', timeout: 15000,
  });
  assert.ifError(r.error);
  assert.equal(r.signal, null);
  assert.equal(r.status, 0, r.stderr);
  console.log(r.stdout.trim());
}

await ensureChvmDir(root);
const label = '42.0.0.0';
const target = join(root, 'installs', label);
const marker = 'test fixture only';
const record = {
  [label]: { revision: '900000001', path: target, size: marker.length, installedAt: '2026-01-01T00:00:00Z' },
};

await withLock(root, async () => {
  const stage = join(root, 'tmp', 'stage-build');
  await mkdir(stage);
  await writeFile(join(stage, 'marker.txt'), marker, { flag: 'wx', mode: 0o600 });
  await rename(stage, target);
  await mkdir(join(root, 'tmp', 'stage-canary'));
  await writeFile(join(root, 'tmp', 'stage-canary', 'marker.txt'), marker, { flag: 'wx', mode: 0o600 });
  await writeInstalledVersions(root, {});
  await writeInstalledVersions(root, record);
  assert.deepEqual(await readInstalledRegistry(root), record);
  inspect('DuringLock');
});

assert.equal(await readFile(join(target, 'marker.txt'), 'utf8'), marker);
assert.ok((await lstat(join(root, 'installed.json'))).isFile());
assert.ok((await readdir(root)).every((name) => !name.startsWith('.installed.json-')));
await withLock(root, async () => {
  assert.deepEqual(await readInstalledRegistry(root), record);
});
inspect('Final');
