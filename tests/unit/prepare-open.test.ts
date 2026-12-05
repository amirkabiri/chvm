import { describe, expect, it, jest } from '@jest/globals';
import { join } from 'node:path';
import { resolveVersion } from '../../src/lib/mapping.js';
import { prepareVersionToOpen } from '../../src/lib/prepare-open.js';
import type { Version } from '../../src/manifest/shared/types.js';

const stable = {
  channel: 'Stable', chromium_main_branch_position: 885287,
  hashes: { angle: '', chromium: '', devtools: '', pdfium: '', skia: '', v8: '', webrtc: '' },
  milestone: 92, platform: 'Mac', previous_version: '', time: 0, version: '92.0.4515.159',
} satisfies Version;
const available = [stable, { ...stable, version: '91.0.4472.77', chromium_main_branch_position: null }];
const path = join('isolated home', 'installs', 'Chromium.app');
const target = { version: stable.version, path };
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

  it('selects a known revision that is already installed without reinstalling', async () => {
    const install = jest.fn<(version: string) => Promise<typeof target>>();
    await expect(prepareVersionToOpen('885287', { [stable.version]: entry }, async () => available, install)).resolves.toEqual(target);
    expect(install).not.toHaveBeenCalled();
  });

  it('installs a missing revision in-process using the resolved exact version', async () => {
    const install = jest.fn<(version: string) => Promise<typeof target>>().mockResolvedValue(target);
    await expect(prepareVersionToOpen('885287', {}, async () => available, install)).resolves.toEqual(target);
    expect(install).toHaveBeenCalledTimes(1);
    expect(install).toHaveBeenCalledWith(stable.version);
  });

  it('propagates the install failure without returning a launch target', async () => {
    const failure = new Error('download failed');
    await expect(prepareVersionToOpen('92', {}, async () => available, async () => { throw failure; })).rejects.toBe(failure);
  });
});
