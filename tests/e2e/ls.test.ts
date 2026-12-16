import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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

  it.each([false, true])('does not create storage while listing (json=%s)', (json) => {
    const options = json ? ['--json'] : [];
    const missing = join(home, 'missing', 'home');
    for (const target of [home, missing]) {
      const result = runBuiltCli(['ls', ...options], target);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe('');
      if (json) {
        expect(JSON.parse(result.stdout)).toEqual({ available: [], installed: {} });
      } else {
        expect(result.stdout).toContain('Run "chvm update" first.');
      }
      expect(readdirSync(home)).toEqual([]);
      expect(existsSync(join(home, 'missing'))).toBe(false);
    }
  });

  it('lists recorded Chromium installs when the catalog cache is absent', () => {
    const cache = join(home, 'installed.json');
    const bytes = JSON.stringify({ '108.0.5306.0': { revision: '1048383', path: '/private/example' } });
    writeFileSync(cache, bytes);

    const result = runBuiltCli(['ls'], home);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('Run "chvm update" first.');
    expect(result.stdout).toContain('Recorded Chromium installs not in the cached catalog:');
    expect(result.stdout).toMatch(/^108\.0\.5306\.0[ \t]+1048383\r?$/m);
    expect(result.stdout).not.toContain('/private/example');
    expect(result.stdout).not.toContain('* installed');
    expect(readFileSync(cache, 'utf8')).toBe(bytes);
  });

  it('shows only unmatched well-formed receipt identities below the catalog', () => {
    writeFileSync(join(home, 'available.json'), JSON.stringify([version]));
    const installed = {
      [version.version]: { revision: '882387' },
      '1048383': { revision: '1048383' },
      '901912': { revision: '901913' },
      'private\nrow': { revision: '42' },
      '108.0.5306.0': { revision: 'bad-revision' },
    };
    writeFileSync(join(home, 'installed.json'), JSON.stringify(installed));

    const result = runBuiltCli(['ls'], home);
    expect(result.status).toBe(0);
    const [catalog, receipts] = result.stdout.split('Recorded Chromium installs not in the cached catalog:');
    expect(catalog).toContain('* installed');
    expect(receipts).toMatch(/^1048383[ \t]+1048383\r?$/m);
    expect(receipts).not.toMatch(/92\.0\.4515\.159|901912|901913|private|108\.0\.5306\.0/);
    expect(JSON.parse(runBuiltCli(['ls', '--json'], home).stdout)).toEqual({ available: [version], installed });
  });

  it('sorts by complete numeric version regardless of channel without changing JSON', () => {
    const available = [
      { version: '158.0.8127.107', chromium_main_branch_position: 1697500, channel: 'Stable' },
      { version: '158.0.8127.99', chromium_main_branch_position: 1696100, channel: 'Canary' },
      { version: '143.0.7448.0', chromium_main_branch_position: 1524024, channel: 'Canary' },
      version,
      { version: '159.0.8150.0', chromium_main_branch_position: 1701200, channel: 'Canary' },
      { version: '158.0.8127.107', chromium_main_branch_position: 1697499, channel: 'Dev' },
    ];
    writeFileSync(join(home, 'available.json'), JSON.stringify(available));
    const env = { CHVM_APPLE_SILICON_PREVIEW: '0' };
    const result = runBuiltCli(['ls'], home, env);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('CATALOG CHANNEL');
    expect(result.stdout).toContain('Catalog channel labels do not identify official Google Chrome binaries.');
    const listed = result.stdout.split(/\r?\n/).map(line => line.split(/\s+/).slice(0, 2));
    expect(listed.filter(([label]) => available.some(row => row.version === label))).toEqual(
      [available[4], available[0], available[5], available[1], available[2], available[3]]
        .map(row => [row.version, String(row.chromium_main_branch_position)]),
    );
    const json = runBuiltCli(['ls', '--json'], home, env);
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual({ available, installed: {} });
  });


  const onAppleSilicon = process.platform === 'darwin' && process.arch === 'arm64' ? it : it.skip;
  onAppleSilicon('distinguishes mapped Stable snapshots, unmapped catalog labels and Preview in EAP', () => {
    const mapped = { version: '158.0.8127.107', chromium_main_branch_position: 1697500, channel: 'Stable' };
    const unmapped = { version: '158.0.8127.99', chromium_main_branch_position: null, channel: 'Stable' };
    writeFileSync(join(home, 'available.json'), JSON.stringify([unmapped, mapped]));

    const env = { CHVM_APPLE_SILICON_PREVIEW: '1' };
    const result = runBuiltCli(['ls'], home, env);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('CATALOG CHANNEL');
    expect(result.stdout).toMatch(/^158\.0\.8127\.107[ \t]+1697500[ \t]+Stable \(snapshot\)\r?$/m);
    expect(result.stdout).toMatch(/^158\.0\.8127\.99[ \t]+-[ \t]+Stable\r?$/m);
    expect(result.stdout).toMatch(/^70\.0\.3538\.0[ \t]+587811[ \t]+Preview\r?$/m);
    expect(result.stdout).toContain('Preview marks a fallback Chromium snapshot.');
    const json = JSON.parse(runBuiltCli(['ls', '--json'], home, env).stdout);
    expect(json.available.filter(({ version }: { version: string }) => version.startsWith('158.'))).toEqual([unmapped, mapped]);
    expect(json.available).toContainEqual({
      version: '70.0.3538.0', chromium_main_branch_position: 587811,
      channel: 'Preview', appleSiliconPreview: true,
    });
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

  it.each([
    ['null', 'null'],
    ['an array', '[{"revision":"882387"}]'],
    ['a boolean', 'true'],
    ['a number', '42'],
    ['a string', '"not a registry"'],
    ['invalid JSON', '{ fixture-detail-not-for-display'],
  ])('rejects %s in installed.json without changing its bytes', (_label, bytes) => {
    const cache = join(home, 'installed.json');
    writeFileSync(join(home, 'available.json'), JSON.stringify([version]));
    writeFileSync(cache, bytes);

    const result = runBuiltCli(['ls', '--json'], home);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Invalid installed Chromium registry (installed.json)');
    expect(result.stderr).toContain('known-good backup');
    expect(result.stderr).not.toContain('chvm update');
    expect(result.stderr).not.toContain('fixture-detail-not-for-display');
    expect(readFileSync(cache, 'utf8')).toBe(bytes);
  });

  it('reports a damaged installed registry before printing the human-readable table', () => {
    const cache = join(home, 'installed.json');
    const bytes = '[]\n';
    writeFileSync(join(home, 'available.json'), JSON.stringify([version]));
    writeFileSync(cache, bytes);

    const result = runBuiltCli(['ls'], home);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Invalid installed Chromium registry (installed.json)');
    expect(result.stderr).toContain('known-good backup');
    expect(result.stderr).not.toContain('chvm update');
    expect(readFileSync(cache, 'utf8')).toBe(bytes);
  });

  it('reports a receipt read failure without echoing its path or mistaking it for damage', () => {
    const registry = join(home, 'installed.json');
    mkdirSync(registry);
    const sentinel = join(registry, 'keep.txt');
    writeFileSync(sentinel, 'keep me');

    const result = runBuiltCli(['ls', '--json'], home);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Cannot read the installed Chromium registry (installed.json)');
    expect(result.stderr).toContain('permissions');
    expect(result.stderr).not.toContain(home);
    expect(result.stderr).not.toContain('known-good backup');
    expect(readFileSync(sentinel, 'utf8')).toBe('keep me');
  });

  it('keeps empty registry objects and legacy receipt data intact', () => {
    const cache = join(home, 'installed.json');
    const other = { ...version, version: '92.0.4515.107' };
    const available = [version, other];
    writeFileSync(join(home, 'available.json'), JSON.stringify(available));
    const legacy = {
      [version.version]: { revision: '882387', legacyMetadata: { sizes: [12, null] } },
      [other.version]: null,
      archived: 'older record',
    };

    for (const installed of [{}, legacy]) {
      const bytes = JSON.stringify(installed, null, 2) + '\n';
      writeFileSync(cache, bytes);

      const result = runBuiltCli(['ls', '--json'], home);

      expect(result.status).toBe(0);
      expect(result.stderr).toBe('');
      expect(JSON.parse(result.stdout)).toEqual({ available, installed });
      expect(readFileSync(cache, 'utf8')).toBe(bytes);
    }

    const table = runBuiltCli(['ls'], home);
    expect(table.status).toBe(0);
    expect(table.stderr).toBe('');
    expect(table.stdout).toMatch(/^92\.0\.4515\.159[ \t]+882387[ \t]+Stable[ \t]+\* installed/m);
    expect(table.stdout.match(/\* installed/g)).toHaveLength(1);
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

  it('accepts a legacy catalog of exactly 8 MiB and refuses one more byte', () => {
    const cache = join(home, 'available.json');
    const data = JSON.stringify([version]);
    const atLimit = data + ' '.repeat(8 * 1024 * 1024 - Buffer.byteLength(data));
    writeFileSync(cache, atLimit);
    const accepted = runBuiltCli(['ls', '--json'], home);
    expect(accepted.status).toBe(0);
    expect(JSON.parse(accepted.stdout).available).toEqual([version]);

    writeFileSync(cache, atLimit + ' ');
    const rejected = runBuiltCli(['ls', '--json'], home);
    expect(rejected.status).toBe(1);
    expect(rejected.stdout).toBe('');
    expect(rejected.stderr).toContain('Cached Chromium catalog (available.json) exceeds 8 MiB.');
    expect(rejected.stderr).toContain('chvm update --force');
    expect(readFileSync(cache, 'utf8')).toHaveLength(atLimit.length + 1);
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
