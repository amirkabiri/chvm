import { describe, expect, it } from '@jest/globals';
import { resolveVersion } from '../../src/lib/chromium-selector.js';

describe('Chromium catalog selection', () => {
  const newest = {
    version: '139.0.7258.3',
    chromium_main_branch_position: 1478000,
  };
  const named = {
    version: '138.0.7204.185',
    chromium_main_branch_position: 1465706,
  };
  const patch = {
    version: '138.0.7204.10',
    chromium_main_branch_position: 1465705,
  };
  const oldest = {
    version: '137.0.7151.120',
    chromium_main_branch_position: null,
  };
  const catalog = [newest, named, patch, oldest];

  it('resolves latest and oldest in a newest-first catalog', () => {
    expect(resolveVersion('latest', catalog)).toBe(newest);
    expect(resolveVersion('oldest', catalog)).toBe(oldest);
  });

  it('prefers the full version over a prefix match', () => {
    expect(resolveVersion(patch.version, catalog)).toBe(patch);
    expect(resolveVersion('138', catalog)).toBe(named);
    expect(resolveVersion('138.0', catalog)).toBe(named);
    expect(resolveVersion('138.0.7204', catalog)).toBe(named);
  });

  it.each(['1', '13', '138.0.72', '138.0.7204.18', '138.', ''])(
    'does not select a browser for incomplete selector %j',
    query => expect(resolveVersion(query, catalog)).toBeNull()
  );

  it('resolves a complete positive branch position, not its prefix', () => {
    expect(resolveVersion('1465706', catalog)).toBe(named);
    expect(resolveVersion('146570', catalog)).toBeNull();
    expect(resolveVersion('0', catalog)).toBeNull();
  });

  it('returns no result for unknown selectors or an empty catalog', () => {
    expect(resolveVersion('999.0.0.0', catalog)).toBeNull();
    expect(resolveVersion('latest', [])).toBeNull();
    expect(resolveVersion('oldest', [])).toBeNull();
  });
});
