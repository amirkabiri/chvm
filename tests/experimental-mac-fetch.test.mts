import assert from 'node:assert/strict';
import {
  mkdtemp,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fetchAppleSiliconTrialArchive } from '../src/lib/experimental-mac-fetch.js';

const skip = process.getuid === undefined;
async function scratch(t: TestContext) {
  const p = await mkdtemp(
    join(await realpath(tmpdir()), 'chvm-fetch-fixture-')
  );
  t.after(() => rm(p, { recursive: true, force: true }));
  return p;
}
test(
  'unknown pins and redirected destinations cannot request bytes',
  { skip },
  async t => {
    const root = await scratch(t);
    const destination = join(root, 'alias');
    await symlink(root, destination, 'dir');
    let downloads = 0;
    const transfer = async () => {
      downloads++;
    };
    await assert.rejects(
      fetchAppleSiliconTrialArchive('M49', root, transfer),
      /Unknown reviewed/
    );
    await assert.rejects(
      fetchAppleSiliconTrialArchive('M50', destination, transfer),
      /mode 0700/
    );
    await assert.rejects(
      fetchAppleSiliconTrialArchive('M50', destination + '/', transfer),
      /mode 0700/
    );
    assert.equal(downloads, 0);
  }
);
test(
  'requests the corresponding immutable object and removes corrupt bytes',
  { skip },
  async t => {
    const root = await scratch(t);
    let invoked = false;
    const pending = fetchAppleSiliconTrialArchive(
      'M50',
      root,
      async (pin, path) => {
        assert.equal(pin.name, 'Mac/378085/chrome-mac.zip');
        const url = new URL(pin.mediaLink);
        assert.equal(url.origin, 'https://storage.googleapis.com');
        assert.equal(url.searchParams.get('generation'), '1456541813557000');
        assert.equal(url.searchParams.get('alt'), 'media');
        invoked = true;
        await writeFile(path, '');
        await truncate(path, pin.size);
        assert.equal((await stat(path)).size, pin.size);
      }
    );
    await assert.rejects(pending, /verify the pinned Chromium ZIP/);
    assert.equal(invoked, true);
    assert.deepEqual(await readdir(root), []);
  }
);
test(
  'a failed transfer or symlink output leaves no retained archive',
  { skip },
  async t => {
    const root = await scratch(t);
    const target = join(root, 'untouched');
    await writeFile(target, 'fixture');
    const pending = fetchAppleSiliconTrialArchive(
      'M92',
      root,
      async (_pin, path) => {
        await symlink(target, path);
      }
    );
    await assert.rejects(pending, /verify the pinned Chromium ZIP/);
    assert.deepEqual(await readdir(root), ['untouched']);
  }
);
