import { describe, expect, it } from '@jest/globals';
import { parseMozillaTarListing } from '../../src/lib/firefox-tar-inventory.js';

const parse = (listing: string) => parseMozillaTarListing(listing, { files: 49, expandedBytes: 279_661_049 });
const header = '-rwxr-xr-x 0/0       20 2025-06-17 15:14:44 ';
const row = (path: string) => header + path + '\n';

describe('pinned Mozilla tar inventory', () => {
  it('accepts ordinary files and GNU tar fractional timestamps', () => {
    expect([...parse(
      row('firefox/firefox') +
      '-rw-r--r-- 0/0 1449 2025-06-17 15:19:21.972947 firefox/browser/firefox.sig\n'
    )]).toEqual([['firefox/firefox', 20], ['firefox/browser/firefox.sig', 1449]]);
  });

  it.each([
    '/firefox/firefox',
    'firefox/../other',
    'firefox/./firefox',
    'firefox//other',
    'firefox/browser/',
    'firefox/file\\nunsafe',
    'other/firefox',
  ])('rejects unsafe listing names: %s', name => {
    expect(() => parse(row(name))).toThrow(/Unexpected/);
  });

  it.each(['lrwxrwxrwx', 'hrwxr-xr-x', 'crw-r---w-', '-rwsr-xr-x', '-rwxrwxr-x', 'drwxr-xr-x'])(
    'rejects linked or special entries and special mode bits: %s',
    mode => {
      expect(() => parse(row('firefox/firefox').replace('-rwxr-xr-x', mode)))
        .toThrow(/Unexpected/);
    }
  );

  it('rejects duplicates, path-type collisions, and oversized entries', () => {
    expect(() => parse(row('firefox/firefox').repeat(2))).toThrow(/duplicate/);
    expect(() => parse(row('firefox/browser') + row('firefox/browser/omni.ja')))
      .toThrow(/Conflicting/);
    expect(() => parse(row('firefox/firefox').replace('       20', '        9999999999')))
      .toThrow(/size/);
  });
  it('applies the selected archive limits rather than the other pin limits', () => {
    const short = row('firefox/firefox') + row('firefox/firefox-bin');
    expect(() => parseMozillaTarListing(short, { files: 1, expandedBytes: 100 })).toThrow(/size/);
    expect(() => parseMozillaTarListing(short, { files: 2, expandedBytes: 39 })).toThrow(/size/);
    expect(parseMozillaTarListing(short, { files: 2, expandedBytes: 40 }).size).toBe(2);
  });

});
