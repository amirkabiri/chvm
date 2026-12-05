import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import AdmZip from 'adm-zip';
import { existsSync } from 'node:fs';
import fs from 'fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  atomicInstall,
  calculateDirectorySize,
  cleanupTempDirectory,
  extractZip,
  moveDirectory,
  verifyAppBundle,
} from '../../src/lib/installer.js';

const host = `${process.platform}/${process.arch}`;
const mac = host === 'darwin/arm64';
const windows = host === 'win32/x64';
const fixtureText = 'fixture data only; never executed';

describe(`installer with generated local fixtures (${host})`, () => {
  let home: string;

  beforeEach(async () => {
    home = await fs.mkdtemp(join(tmpdir(), 'chvm-installer-'));
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await fs.rm(home, { recursive: true, force: true });
  });

  async function fixtureFile(path: string, mode?: number): Promise<void> {
    await fs.mkdir(dirname(path), { recursive: true });
    await fs.writeFile(path, fixtureText);
    if (mode !== undefined) await fs.chmod(path, mode);
  }

  it('extracts nested contents and reports one count for each file, not each directory', async () => {
    const archive = join(home, 'fixture.zip');
    const destination = join(home, 'extracted');
    const zip = new AdmZip();
    const bytes = Buffer.from([0, 1, 255, 3]);
    zip.addFile('nested/', Buffer.alloc(0));
    zip.addFile('nested/marker.txt', Buffer.from(fixtureText));
    zip.addFile('data.bin', bytes);
    zip.writeZip(archive);

    const progress: number[] = [];
    await extractZip(archive, destination, sample => progress.push(sample.extractedFiles));

    expect(await fs.readFile(join(destination, 'nested', 'marker.txt'), 'utf8')).toBe(fixtureText);
    expect(await fs.readFile(join(destination, 'data.bin'))).toEqual(bytes);
    expect(progress).toEqual([1, 2]);
  });

  it('rejects a non-ZIP file without extracting any entries', async () => {
    const archive = join(home, 'invalid.zip');
    const destination = join(home, 'extracted');
    await fs.writeFile(archive, 'not a ZIP file');

    await expect(extractZip(archive, destination)).rejects.toThrow('Failed to extract zip');

    expect(await fs.readdir(destination)).toEqual([]);
  });

  it('promotes only the selected staging directory and removes discarded staging files', async () => {
    const destination = join(home, 'install');
    await atomicInstall(async stage => {
      const selected = join(stage, 'candidate');
      await fixtureFile(join(selected, 'marker.txt'));
      await fixtureFile(join(stage, 'discarded.txt'));
      expect(existsSync(destination)).toBe(false);
      return selected;
    }, destination, home);

    expect(await fs.readdir(destination)).toEqual(['marker.txt']);
    expect(await fs.readFile(join(destination, 'marker.txt'), 'utf8')).toBe(fixtureText);
    expect(await fs.readdir(join(home, 'tmp'))).toEqual([]);
  });

  it('cleans up a failed staging callback without replacing the existing directory', async () => {
    const destination = join(home, 'install');
    const previous = join(destination, 'previous.txt');
    await fixtureFile(previous);
    const failure = new Error('fixture candidate is incomplete');

    await expect(atomicInstall(async stage => {
      await fixtureFile(join(stage, 'incomplete', 'marker.txt'));
      throw failure;
    }, destination, home)).rejects.toBe(failure);

    expect(await fs.readdir(destination)).toEqual(['previous.txt']);
    expect(await fs.readFile(previous, 'utf8')).toBe(fixtureText);
    expect(await fs.readdir(join(home, 'tmp'))).toEqual([]);
  });

  it('rejects an incomplete application layout without a browser executable', async () => {
    const candidate = join(home, 'candidate');
    await fs.mkdir(join(candidate, 'Contents', 'MacOS'), { recursive: true });
    await fs.mkdir(join(candidate, 'chrome-win'), { recursive: true });

    await expect(verifyAppBundle(candidate)).resolves.toBe(false);
  });

  (mac ? it : it.skip)('repairs only the expected regular macOS executable when requested', async () => {
    const candidate = join(home, 'candidate');
    const executable = join(candidate, 'Contents', 'MacOS', 'Chromium');
    const data = join(dirname(executable), 'data.txt');
    await fixtureFile(executable, 0o644);
    await fixtureFile(data, 0o644);

    await expect(verifyAppBundle(candidate)).resolves.toBe(false);
    await expect(verifyAppBundle(candidate, { repairMacExecutableMode: true })).resolves.toBe(true);
    expect((await fs.stat(executable)).mode & 0o777).toBe(0o744);
    expect((await fs.stat(data)).mode & 0o777).toBe(0o644);
  });

  (windows ? it : it.skip)('accepts a nested Windows browser and requires a regular executable file', async () => {
    const candidate = join(home, 'candidate');
    const executable = join(candidate, 'chrome-win', 'chrome.exe');
    await fs.mkdir(executable, { recursive: true });
    await expect(verifyAppBundle(candidate, { requireFullBrowser: true })).resolves.toBe(false);

    await fs.rmdir(executable);
    await fixtureFile(executable);
    await expect(verifyAppBundle(candidate, { requireFullBrowser: true })).resolves.toBe(true);
  });

  (windows ? it : it.skip)('recognizes headless-only Windows layout only when full browser is not required', async () => {
    const candidate = join(home, 'candidate');
    await fixtureFile(join(candidate, 'chrome-headless-shell.exe'));

    await expect(verifyAppBundle(candidate)).resolves.toBe(true);
    await expect(verifyAppBundle(candidate, { requireFullBrowser: true })).resolves.toBe(false);
  });

  it('reports the total byte size of nested files, including zero for an empty directory', async () => {
    const candidate = join(home, 'candidate');
    await fs.mkdir(join(candidate, 'nested'), { recursive: true });
    await expect(calculateDirectorySize(candidate)).resolves.toBe(0);

    await fs.writeFile(join(candidate, 'one.bin'), Buffer.from([0, 255, 1]));
    await fs.writeFile(join(candidate, 'nested', 'two.bin'), Buffer.from([42, 20]));
    await expect(calculateDirectorySize(candidate)).resolves.toBe(5);
    await expect(calculateDirectorySize(join(candidate, 'absent'))).rejects.toThrow('Directory does not exist');
  });

  it('moves a directory on the same test filesystem and removes its old path', async () => {
    const source = join(home, 'source');
    const destination = join(home, 'destination');
    await fixtureFile(join(source, 'marker.txt'), process.platform === 'win32' ? undefined : 0o744);

    await moveDirectory(source, destination);

    expect(existsSync(source)).toBe(false);
    const moved = join(destination, 'marker.txt');
    expect(await fs.readFile(moved, 'utf8')).toBe(fixtureText);
    if (process.platform !== 'win32') {
      expect((await fs.stat(moved)).mode & 0o777).toBe(0o744);
    }
  });

  it('copies nested data and removes the source when rename reports injected EXDEV', async () => {
    const source = join(home, 'source');
    const destination = join(home, 'destination');
    await fixtureFile(join(source, 'nested', 'marker.txt'));
    // Force exactly one error. Source and destination are still on one real filesystem.
    const rename = jest.spyOn(fs, 'rename').mockRejectedValueOnce(
      Object.assign(new Error('fixture cross-device rename error'), { code: 'EXDEV' })
    );

    await moveDirectory(source, destination);

    expect(rename).toHaveBeenCalledWith(source, destination);
    expect(await fs.readFile(join(destination, 'nested', 'marker.txt'), 'utf8')).toBe(fixtureText);
    expect(existsSync(source)).toBe(false);
  });

  it('removes nested staging data and allows repeated cleanup', async () => {
    const candidate = join(home, 'candidate');
    await fixtureFile(join(candidate, 'nested', 'marker.txt'));

    await cleanupTempDirectory(candidate);
    expect(existsSync(candidate)).toBe(false);
    await expect(cleanupTempDirectory(candidate)).resolves.toBeUndefined();
  });
});
