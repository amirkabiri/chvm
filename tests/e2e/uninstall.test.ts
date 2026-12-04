import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runBuiltCli } from '../helpers/run-built-cli.js';
import { cleanupTestDir, createTestDir } from '../helpers/test-utils.js';

const target = '92.0.4515.159';
const other = '92.0.4515.107';

describe('chvm uninstall (bundled CLI)', () => {
  let home: string;
  let registry: string;

  beforeEach(() => {
    home = createTestDir();
    registry = join(home, 'installed.json');
  });

  afterEach(() => cleanupTestDir(home));

  function fixture(version: string, createFiles = true) {
    const path = join(home, 'installs', version);
    const profile = join(home, 'profiles', version);
    const temp = join(home, 'tmp', version);
    const dirs = [path, profile, temp];
    if (createFiles) {
      for (const dir of dirs) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'fixture.txt'), version);
      }
    }
    return {
      dirs,
      entry: { path, revision: '882387', installedAt: '2026-01-01T00:00:00Z', size: 10 },
    };
  }

  it('removes the exact version and leaves another build of the same major alone', () => {
    const selected = fixture(target);
    const untouched = fixture(other);
    writeFileSync(registry, JSON.stringify({ [target]: selected.entry, [other]: untouched.entry }));

    const result = runBuiltCli(['uninstall', target], home);

    expect(result.status).toBe(0);
    expect(result.stderr).toContain(`Uninstalled ${target}`);
    for (const dir of selected.dirs) expect(existsSync(dir)).toBe(false);
    for (const dir of untouched.dirs) {
      expect(readFileSync(join(dir, 'fixture.txt'), 'utf8')).toBe(other);
    }
    expect(JSON.parse(readFileSync(registry, 'utf8'))).toEqual({ [other]: untouched.entry });
  });

  it('clears stale metadata when the version files are already missing', () => {
    const selected = fixture(target, false);
    writeFileSync(registry, JSON.stringify({ [target]: selected.entry }));

    const result = runBuiltCli(['uninstall', target], home);

    expect(result.status).toBe(0);
    expect(JSON.parse(readFileSync(registry, 'utf8'))).toEqual({});
  });

  it('does not mutate the registry when the requested version is not installed', () => {
    const existing = fixture(other);
    const original = JSON.stringify({ [other]: existing.entry });
    writeFileSync(registry, original);

    const result = runBuiltCli(['uninstall', target], home);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`Version "${target}" is not installed.`);
    expect(readFileSync(registry, 'utf8')).toBe(original);
    for (const dir of existing.dirs) {
      expect(readFileSync(join(dir, 'fixture.txt'), 'utf8')).toBe(other);
    }
  });
});
