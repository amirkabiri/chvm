import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { writeFileSync } from 'node:fs';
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

  it('marks installed Chromium versions', () => {
    writeFileSync(join(home, 'available.json'), JSON.stringify([version]));
    writeFileSync(
      join(home, 'installed.json'),
      JSON.stringify({ [version.version]: { revision: '882387' } })
    );
    const result = runBuiltCli(['ls'], home);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^92\b[^\r\n]*\* installed/m);
  });

  it('exits nonzero and reports a damaged cache', () => {
    writeFileSync(join(home, 'available.json'), 'not JSON');
    const result = runBuiltCli(['ls', '--json'], home);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Error:');
  });
});
