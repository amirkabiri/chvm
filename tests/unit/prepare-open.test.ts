import { describe, expect, it, jest } from '@jest/globals';
import { join } from 'node:path';
import { resolveVersion } from '../../src/lib/chromium-selector.js';
import { prepareVersionToOpen } from '../../src/lib/prepare-open.js';
import type { Version } from '../../src/manifest/shared/types.js';

const stable = {
  channel: 'Stable', chromium_main_branch_position: 885287,
  hashes: { angle: '', chromium: '', devtools: '', pdfium: '', skia: '', v8: '', webrtc: '' },
  milestone: 92, platform: 'Mac', previous_version: '', time: 0, version: '92.0.4515.159',
} satisfies Version;
const available = [stable, { ...stable, version: '91.0.4472.77', chromium_main_branch_position: null }];
const path = join('isolated home', 'installs', 'Chromium.app');
const target = { version: stable.version, revision: '885287' };
const entry = { path, revision: '885287', installedAt: '', size: 1 };

describe('snapshot selection and preparation', () => {
  it.each([stable.version, '92', '885287'])('resolves %s to the requested build', query => {
    expect(resolveVersion(query, available)).toEqual(stable);
  });

  it.each(['88528', '885288', 'null'])('does not guess a revision for %s', query => {
    expect(resolveVersion(query, available)).toBeNull();
  });

  it('opens an exact installed build even when the catalog cannot be read', async () => {
    const read = jest.fn<() => Promise<Version[]>>().mockRejectedValue(new Error('offline'));
    const install = jest.fn<(version: string) => Promise<typeof target>>();
    await expect(prepareVersionToOpen(stable.version, { [stable.version]: entry }, read, install)).resolves.toEqual(target);
    expect(read).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });

  it('selects a known installed revision without reading the catalog or reinstalling', async () => {
    const read = jest.fn<() => Promise<Version[]>>().mockRejectedValue(new Error('offline'));
    const install = jest.fn<(version: string) => Promise<typeof target>>();
    await expect(prepareVersionToOpen('885287', { [stable.version]: entry }, read, install)).resolves.toEqual(target);
    expect(read).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });

  it.each(['885287', '92', 'latest', 'oldest', stable.version])('pins %s to an exact revision before installing', async query => {
    const install = jest.fn<(version: string) => Promise<typeof target>>().mockResolvedValue(target);
    await expect(prepareVersionToOpen(query, {}, async () => [stable], install)).resolves.toEqual(target);
    expect(install).toHaveBeenCalledTimes(1);
    expect(install).toHaveBeenCalledWith(entry.revision, { exactRevision: true });
  });

  it('propagates the install failure without returning a launch target', async () => {
    const failure = new Error('download failed');
    await expect(prepareVersionToOpen('92', {}, async () => available, async () => { throw failure; })).rejects.toBe(failure);
  });

  it('does not reuse the old installation when its label points to another revision', async () => {
    const remapped = [{ ...stable, chromium_main_branch_position: 885999 }];
    const install = jest.fn<(selector: string) => Promise<typeof target>>()
      .mockRejectedValue(new Error('different revision'));
    await expect(prepareVersionToOpen('885999', { [stable.version]: entry }, async () => remapped, install))
      .rejects.toThrow('different revision');
    expect(install).toHaveBeenCalledWith('885999', { exactRevision: true });
  });

  it('reuses a matching installed artifact for latest without reinstalling', async () => {
    const install = jest.fn<(selector: string) => Promise<typeof target>>();
    await expect(prepareVersionToOpen('latest', {
      [stable.version]: entry,
    }, async () => [stable], install)).resolves.toEqual(target);
    expect(install).not.toHaveBeenCalled();
  });

  it('keeps revision-keyed installed records usable offline', async () => {
    const read = jest.fn<() => Promise<Version[]>>().mockRejectedValue(new Error('offline'));
    const install = jest.fn<(selector: string) => Promise<typeof target>>();
    await expect(prepareVersionToOpen(entry.revision, {
      [entry.revision]: entry,
    }, read, install)).resolves.toEqual({ version: entry.revision, revision: entry.revision });
    expect(read).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });

  it('refuses to guess between multiple installed labels for the same revision', async () => {
    const read = jest.fn<() => Promise<Version[]>>();
    const install = jest.fn<(selector: string) => Promise<typeof target>>();
    await expect(prepareVersionToOpen(entry.revision, {
      [stable.version]: entry,
      '92.0.4515.160': { ...entry, path: join('other home', 'Chromium.app') },
    }, read, install)).rejects.toThrow('Multiple installations');
    expect(read).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });
});
