import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ensureChvmDir, readInstalledRegistry, writeInstalledVersions } from '../../../src/lib/storage.js';
import { withLock } from '../../../src/lib/lock.js';

let phase = 10;
async function main() {
  const [root, verifier] = process.argv.slice(2);
  assert.equal(process.argv.length, 4);
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  assert.match(root, /\\work\\private$/);

  function verify(op: '--make-root' | '--during' | '--final') {
    const r = spawnSync(verifier, [op, root], { timeout: 10000, windowsHide: true });
    assert.ifError(r.error);
    assert.equal(r.signal, null);
    assert.equal(r.status, 0, r.stderr?.toString('utf8'));
  }
  try {
    verify('--make-root');
    assert.deepEqual(await readdir(root), []);
    phase = 20;
    await ensureChvmDir(root);
    const version = '42.0.0.0';
    const target = join(root, 'installs', version);
    const marker = 'inert standard-user fixture';
    const receipt = {
      [version]: { revision: '900000001', path: target, size: marker.length, installedAt: '2026-01-01T00:00:00Z' },
    };
    await withLock(root, async () => {
      const stage = join(root, 'tmp', 'stage-build');
      await mkdir(stage);
      await writeFile(join(stage, 'marker.txt'), marker, { flag: 'wx', mode: 0o600 });
      await rename(stage, target);
      await mkdir(join(root, 'tmp', 'stage-canary'));
      await writeFile(join(root, 'tmp', 'stage-canary', 'marker.txt'), marker, { flag: 'wx', mode: 0o600 });
      await writeInstalledVersions(root, {});
      await writeInstalledVersions(root, receipt);
      assert.deepEqual(await readInstalledRegistry(root), receipt);
      phase = 30;
      verify('--during');
    });
    phase = 40;
    assert.equal(await readFile(join(target, 'marker.txt'), 'utf8'), marker);
    assert.ok((await lstat(join(root, 'installed.json'))).isFile());
    assert.ok((await readdir(root)).every((name) => !name.startsWith('.installed.json-')));
    await withLock(root, async () => {
      assert.deepEqual(await readInstalledRegistry(root), receipt);
    });
    verify('--final');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

// Parent receives only a fixed phase code, not the child identity, ACL or path.
void main().catch(() => { process.exitCode = phase; });
