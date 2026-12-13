import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { holdPreviewHomeSiblings as hold, inspectPreviewHomeSiblings as inspect } from './preview-home-siblings.mjs';

const supported = typeof process.getuid === 'function';

test('observes distinct siblings without changing either existing receipt', { skip: !supported }, async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'chvm-isolated-home-'));
  try {
    const usual = join(root, 'stable home');
    const preview = join(root, 'preview home');
    await Promise.all([mkdir(usual, { mode: 0o700 }), mkdir(preview, { mode: 0o700 })]);
    const receipt = home => join(home, 'installed.json');
    const oldBytes = '{"50":{"revision":"1"}}\n';
    const newBytes = '{"50":{"revision":"2"}}\n';
    await Promise.all([writeFile(receipt(usual), oldBytes), writeFile(receipt(preview), newBytes)]);
    assert.deepEqual(await inspect(usual, preview), { distinctCanonicalSiblingSnapshot: true });
    assert.equal(await readFile(receipt(usual), 'utf8'), oldBytes);
    assert.equal(await readFile(receipt(preview), 'utf8'), newBytes);
    await assert.rejects(inspect(usual, usual), /distinct sibling/);
    await assert.rejects(inspect(root, preview), /distinct sibling/);
    await assert.rejects(inspect(usual, root), /distinct sibling/);
    await chmod(preview, 0o755);
    await assert.rejects(inspect(usual, preview), /owned and private/);
    await chmod(preview, 0o700);
    const alias = join(root, 'alias');
    await symlink(usual, alias, 'dir');
    await assert.rejects(inspect(usual, alias), /aliases are not admitted/);
    await assert.rejects(inspect('stable home', preview), /absolute normalized/);
    await assert.rejects(inspect(usual, join(root, 'not-created')), { code: 'ENOENT' });
    assert.equal(await readFile(receipt(usual), 'utf8'), oldBytes);
    assert.equal(await readFile(receipt(preview), 'utf8'), newBytes);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('declines before reading directories on unsupported hosts', { skip: supported }, async () => {
  await assert.rejects(inspect('never-read', 'never-read'), /proof is unavailable/);
});


test('refuses a replaced name even when the new private sibling passes a fresh path-only check', { skip: !supported }, async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'chvm-held-home-'));
  const usual = join(root, 'stable');
  const preview = join(root, 'preview');
  const retired = join(root, 'retired');
  const receipt = home => join(home, 'installed.json');
  let guard;
  try {
    await mkdir(usual, { mode: 0o700 });
    await mkdir(preview, { mode: 0o700 });
    await writeFile(receipt(usual), 'ordinary fixture\n');
    await writeFile(receipt(preview), 'original preview fixture\n');
    guard = await hold(usual, preview);
    assert.deepEqual(await guard.recheck(), { heldSiblingNamesMatch: true });
    await rename(preview, retired);
    await mkdir(preview, { mode: 0o700 });
    await writeFile(receipt(preview), 'replacement fixture\n');

    assert.deepEqual(await inspect(usual, preview), { distinctCanonicalSiblingSnapshot: true });
    await assert.rejects(guard.recheck(), /no longer identifies its held directory/);
    assert.equal(await readFile(receipt(usual), 'utf8'), 'ordinary fixture\n');
    assert.equal(await readFile(receipt(retired), 'utf8'), 'original preview fixture\n');
    assert.equal(await readFile(receipt(preview), 'utf8'), 'replacement fixture\n');

    await guard.close();
    await assert.rejects(guard.recheck(), /observation was closed/);
  } finally {
    try {
      await guard?.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test('declines held observation before reading on unsupported hosts', { skip: supported }, async () => {
  await assert.rejects(hold('never-read', 'never-read'), /held-home proof is unavailable/);
});
