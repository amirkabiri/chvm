import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { createHash } from 'node:crypto';
import { chmod, link, mkdir, readFile, realpath, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { verifyFirefoxLaunchTree } from '../../src/lib/firefox-launch-tree.js';
import { cleanupTestDir, createTestDir } from '../helpers/test-utils.js';

const linux = process.platform === 'linux' && process.arch === 'x64' && Boolean(process.getuid?.());
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const inventory = {
  'firefox/firefox': { size: 4, sha256: digest('stub') },
  'firefox/browser/resource': { size: 0, sha256: digest('') },
};
const message = 'The installed Firefox files do not match the reviewed archive.';

(linux ? describe : describe.skip)('Firefox launch file admission (inert Linux fixtures)', () => {
  let temp: string;
  let root: string;
  let binary: string;
  let resources: string;

  beforeEach(async () => {
    temp = createTestDir();
    root = join(await realpath(temp), 'firefox');
    binary = join(root, 'firefox');
    resources = join(root, 'browser');
    await mkdir(resources, { recursive: true, mode: 0o700 });
    await writeFile(binary, 'stub', { mode: 0o700 });
    await writeFile(join(resources, 'resource'), '', { mode: 0o600 });
  });
  afterEach(() => cleanupTestDir(temp));

  const accept = (root: string) => verifyFirefoxLaunchTree(root, inventory);

  it('reads regular files only, including an empty resource', async () => {
    await expect(accept(root)).resolves.toBeUndefined();
    expect(await readFile(binary, 'utf8')).toBe('stub');
  });
  it('refuses equal-length changed bytes without editing them', async () => {
    await writeFile(binary, 'fail');
    await expect(accept(root)).rejects.toThrow(message);
    expect(await readFile(binary, 'utf8')).toBe('fail');
  });
  it('refuses an unexpected file or missing reviewed file', async () => {
    const extra = join(resources, 'extra');
    await writeFile(extra, 'unexpected');
    await expect(accept(root)).rejects.toThrow(message);
    await unlink(extra);
    await unlink(join(resources, 'resource'));
    await expect(accept(root)).rejects.toThrow(message);
  });
  it('refuses a symlink even when its target has the expected bytes', async () => {
    const target = join(temp, 'outside');
    await rename(binary, target);
    await symlink(target, binary);
    await expect(accept(root)).rejects.toThrow(message);
    expect(await readFile(target, 'utf8')).toBe('stub');
  });
  it('refuses a redirected child directory or root', async () => {
    const target = join(temp, 'outside');
    await rename(resources, target);
    await symlink(target, resources, 'dir');
    await expect(accept(root)).rejects.toThrow(message);
    const alias = join(temp, 'alias');
    await symlink(root, alias, 'dir');
    await expect(accept(alias)).rejects.toThrow(message);
  });
  it('refuses a hardlinked or shared writable file', async () => {
    const target = join(temp, 'alias');
    await link(binary, target);
    await expect(accept(root)).rejects.toThrow(message);
    await unlink(target);
    await chmod(binary, 0o770);
    await expect(accept(root)).rejects.toThrow(message);
  });
  it('rejects malformed inventory paths and collisions before walking', async () => {
    await expect(verifyFirefoxLaunchTree(root, {
      ...inventory, 'firefox/../outside': inventory['firefox/firefox'],
    })).rejects.toThrow(message);
    await expect(verifyFirefoxLaunchTree(root, {
      ...inventory, 'firefox/browser': inventory['firefox/firefox'],
    })).rejects.toThrow(message);
  });
});
