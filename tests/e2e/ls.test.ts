import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestDir, cleanupTestDir } from '../helpers/test-utils.js';
import { runBuiltCli } from '../helpers/run-built-cli.js';

const version = {
  version: '92.0.4515.159',
  chromium_main_branch_position: 882387,
  channel: 'Stable',
};

describe('chvm ls (bundled CLI)', () => {
  let home: string;
  beforeEach(() => {
    home = createTestDir();
  });
  afterEach(() => cleanupTestDir(home));

  it('tells the user to update when the cache is empty', () => {
    const result = runBuiltCli(['ls'], home);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Run "chvm update" first.');
  });

  it('emits empty structured JSON before the first update', () => {
    const result = runBuiltCli(['ls', '--json'], home);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toEqual({ available: [], installed: {} });
  });

  it('emits structured JSON even when nothing is installed', () => {
    writeFileSync(join(home, 'available.json'), JSON.stringify([version]));
    const result = runBuiltCli(['ls', '--json'], home);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toEqual({
      available: [version],
      installed: {},
    });
  });

  it('preserves exact version keys in JSON for same-major builds', () => {
    const other = { ...version, version: '92.0.4515.107' };
    const available = [version, other];
    const installed = {
      [version.version]: { revision: '882387' },
      [other.version]: { revision: '881234' },
    };
    writeFileSync(join(home, 'available.json'), JSON.stringify(available));
    writeFileSync(join(home, 'installed.json'), JSON.stringify(installed));

    const result = runBuiltCli(['ls', '--json'], home);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toEqual({ available, installed });
  });

  it('shows copyable full labels and distinguishes selected and recorded revisions', () => {
    const other = { ...version, version: '92.0.4515.107', chromium_main_branch_position: 881234 };
    writeFileSync(join(home, 'available.json'), JSON.stringify([version, other]));
    writeFileSync(
      join(home, 'installed.json'),
      JSON.stringify({
        [version.version]: { revision: '882387' },
        [other.version]: { revision: '881000' },
      })
    );

    const result = runBuiltCli(['ls'], home);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('CATALOG REVISION');
    expect(result.stdout).toMatch(/^92\.0\.4515\.159[ \t]+882387[ \t]+Stable[ \t]+\* installed/m);
    expect(result.stdout).toMatch(/^92\.0\.4515\.107[ \t]+881234[ \t]+Stable[ \t]+recorded revision 881000/m);
    expect(result.stdout.match(/\* installed/g)).toHaveLength(1);
  });

  it('labels a revision-only row without misrepresenting an unmapped row', () => {
    const catalog = [
      { version: '', chromium_main_branch_position: 882387 },
      { version: '92.0.4515.107', chromium_main_branch_position: null, channel: 'Stable' },
      { version: '91.0.4498.3', revision: '880000' },
    ];
    writeFileSync(join(home, 'available.json'), JSON.stringify(catalog));
    writeFileSync(
      join(home, 'installed.json'),
      JSON.stringify({ '882387': { revision: '882387' }, '92.0.4515.107': { revision: '881234' } })
    );

    const result = runBuiltCli(['ls'], home);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^-[ \t]+882387[ \t]+-[ \t]+\* installed/m);
    expect(result.stdout).toMatch(/^92\.0\.4515\.107[ \t]+-[ \t]+Stable[ \t]+recorded revision 881234/m);
    expect(result.stdout).toMatch(/^91\.0\.4498\.3[ \t]+-[ \t]+-[ \t]*\r?$/m);
    expect(result.stdout).not.toContain('880000');
  });

  it('keeps a cached label or channel on one line in table output', () => {
    const row = { ...version, version: '92.0.4515.159\nextra-row', channel: 'Stable\tfield' };
    writeFileSync(join(home, 'available.json'), JSON.stringify([row]));
    const result = runBuiltCli(['ls'], home);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('92.0.4515.159?extra-row');
    expect(result.stdout).toContain('Stable?field');
    expect(runBuiltCli(['ls', '--json'], home).stdout).toContain(JSON.stringify(row.version));
  });

  it.each([
    ['invalid JSON', 'not JSON'],
    ['null catalog', 'null'],
    ['object catalog', '{}'],
    ['invalid row', JSON.stringify([version, null])],
    ['invalid position', JSON.stringify([{ ...version, chromium_main_branch_position: '882387' }])],
  ])('rejects %s without printing partial JSON or changing the cache', (_label, bytes) => {
    const cache = join(home, 'available.json');
    writeFileSync(cache, bytes);
    const result = runBuiltCli(['ls', '--json'], home);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('available.json');
    expect(result.stderr).toContain('chvm update --force');
    expect(readFileSync(cache, 'utf8')).toBe(bytes);
  });

  it('keeps reading intentionally empty and legacy revision-only catalogs', () => {
    const cache = join(home, 'available.json');
    const legacy = { version: '', chromium_main_branch_position: 882387 };
    for (const available of [[], [legacy]]) {
      const bytes = JSON.stringify(available);
      writeFileSync(cache, bytes);
      const result = runBuiltCli(['ls', '--json'], home);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe('');
      expect(JSON.parse(result.stdout)).toEqual({ available, installed: {} });
      expect(readFileSync(cache, 'utf8')).toBe(bytes);
    }
  });
});
