import { describe, expect, it } from '@jest/globals';
import { previewCatalog } from '../../src/manifest/preview-catalog.js';

function release(
  version: string,
  channel: string,
  position: number | null,
  platform = 'Mac'
) {
  return {
    version,
    channel,
    platform,
    chromium_main_branch_position: position,
  };
}

function exact(revision: number, target = 'Mac_Arm') {
  return { target, revision: String(revision) };
}

describe('maintainer-only Chromium catalog preview', () => {
  it('keeps a singleton with an exact match and excludes null or unmatched releases', () => {
    const eligible = release('92.0.4515.2', 'Beta', 102);
    expect(
      previewCatalog(
        'Mac_Arm',
        [
          { ...eligible, otherSourceMetadata: 'not a preview field' },
          release('92.0.4515.3', 'Stable', null),
          release('92.0.4515.4', 'Stable', 104),
        ],
        [exact(102), exact(106)]
      )
    ).toEqual({
      mode: 'preview-only',
      target: 'Mac_Arm',
      rows: [eligible],
    });
  });

  it.each([
    ['Stable', 'Beta'],
    ['Beta', 'Canary'],
    ['Canary', 'Dev'],
  ])(
    'prefers %s over %s at both the revision and the major',
    (preferred, lower) => {
      const winner = release('92.0.4515.2', preferred, 102);
      // A lower-ranked label on the same revision must not add a second major;
      // a lower-ranked label on another revision must not replace the winner.
      const rows = [
        release('93.0.4577.1', lower, 102),
        release('92.0.4515.3', lower, 103),
        winner,
      ];
      expect(
        previewCatalog('Mac_Arm', rows, [exact(103), exact(102)]).rows
      ).toEqual([winner]);
    }
  );

  it('keeps the first occurrence within an equal-channel revision', () => {
    const first = release('92.0.4515.2', 'Stable', 102);
    const second = release('93.0.4577.3', 'Stable', 102);
    expect(
      previewCatalog('Mac_Arm', [first, second], [exact(102)]).rows
    ).toEqual([first]);
    expect(
      previewCatalog('Mac_Arm', [second, first], [exact(102)]).rows
    ).toEqual([second]);
  });

  it('uses exact-inventory order for equal-channel matches on different revisions', () => {
    const first = release('92.0.4515.2', 'Stable', 102);
    const second = release('92.0.4515.3', 'Stable', 103);
    const rows = [first, second];
    expect(
      previewCatalog('Mac_Arm', rows, [exact(103), exact(102)]).rows
    ).toEqual([second]);
    expect(
      previewCatalog('Mac_Arm', rows, [exact(102), exact(103)]).rows
    ).toEqual([first]);
  });

  it('orders preview rows by numeric descending major', () => {
    const nine = release('9.0.0.1', 'Stable', 101);
    const ten = release('10.0.0.1', 'Canary', 102);
    const oneHundred = release('100.0.0.1', 'Dev', 103);
    expect(
      previewCatalog(
        'Mac_Arm',
        [ten, nine, oneHundred],
        [exact(101), exact(103), exact(102)]
      ).rows
    ).toEqual([oneHundred, ten, nine]);
  });

  it('keeps Mac and Windows release and archive evidence separate', () => {
    const mac = release('92.0.4515.2', 'Stable', 102);
    const windows = release('93.0.4577.3', 'Stable', 102, 'Windows');
    expect(previewCatalog('Mac_Arm', [mac], [exact(102)]).rows).toEqual([mac]);
    expect(
      previewCatalog('Win_x64', [windows], [exact(102, 'Win_x64')])
    ).toEqual({
      mode: 'preview-only',
      target: 'Win_x64',
      rows: [windows],
    });
    expect(() =>
      previewCatalog('Mac_Arm', [mac], [exact(102, 'Win_x64')])
    ).toThrow();
    expect(() =>
      previewCatalog('Win_x64', [windows, mac], [exact(102, 'Win_x64')])
    ).toThrow();
  });

  it.each([
    ['invalid version', release('92.0.not-a-build.2', 'Stable', 103)],
    ['invalid channel', release('92.0.4515.3', 'Nightly', 103)],
    ['unsafe branch position', release('92.0.4515.3', 'Stable', 2 ** 53)],
    ['invalid release row', null],
  ])('fails closed when otherwise usable input contains %s', (_case, bad) => {
    const eligible = release('92.0.4515.2', 'Stable', 102);
    expect(() =>
      previewCatalog('Mac_Arm', [eligible, bad], [exact(102)])
    ).toThrow();
  });

  it('refuses malformed or duplicate exact-match identifiers', () => {
    const eligible = release('92.0.4515.2', 'Stable', 102);
    expect(() =>
      previewCatalog(
        'Mac_Arm',
        [eligible],
        [exact(102), { target: 'Mac_Arm', revision: '0102' }]
      )
    ).toThrow();
    expect(() =>
      previewCatalog('Mac_Arm', [eligible], [exact(102), exact(102)])
    ).toThrow();
  });

  it('refuses unsupported targets and a preview with no eligible match', () => {
    const eligible = release('92.0.4515.2', 'Stable', 102);
    expect(() => previewCatalog('Mac', [eligible], [exact(102)])).toThrow();
    expect(() => previewCatalog('Mac_Arm', [eligible], [exact(103)])).toThrow();
  });
});
