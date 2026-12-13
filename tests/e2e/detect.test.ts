import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { readdirSync } from 'node:fs';
import { createTestDir, cleanupTestDir } from '../helpers/test-utils.js';
import { runBuiltCli } from '../helpers/run-built-cli.js';

describe('detect (bundled CLI)', () => {
  let home: string;
  beforeEach(() => { home = createTestDir(); });
  afterEach(() => cleanupTestDir(home));

  it('describes read-only detection in top-level help', () => {
    const result = runBuiltCli(['--help'], home);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toMatch(/detect\s+\[options\]\s+Check installed Safari,\s+Firefox,\s+or\s+Edge\s+without\s+launching/);
    expect(readdirSync(home)).toEqual([]);
  });

  it('documents read-only host scope and JSON output', () => {
    const result = runBuiltCli(['detect', '--help'], home);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('Windows x64');
    expect(result.stdout).toContain('macOS ARM64: system Safari and Firefox');
    expect(result.stdout).toContain('--json --json-version 2');
    expect(result.stdout).toContain('--json');
    expect(result.stdout).toContain('Google Chrome is not detected');
    expect(result.stdout).toContain('Use chvm ls to see Chromium builds managed by chvm');
    expect(result.stdout).toContain('have not been launched');
    expect(readdirSync(home)).toEqual([]);
  });

  it('rejects a schema option without JSON and rejects invalid versions', () => {
    const noJson = runBuiltCli(['detect', '--json-version', '2'], home);
    expect(noJson.status).toBe(1);
    expect(noJson.stderr).toContain('--json-version requires --json');
    expect(noJson.stdout).toBe('');
    const invalid = runBuiltCli(['detect', '--json', '--json-version', '3'], home);
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain('Allowed choices are 1, 2');
    expect(readdirSync(home)).toEqual([]);
  });

  // Do not inspect runner applications in the ordinary cross-platform suite.
  // Native positive checks use the separately guarded discovery workflow.
  if (!((process.platform === 'win32' && process.arch === 'x64') ||
        (process.platform === 'darwin' && process.arch === 'arm64'))) {
    it('reports an unsupported host as an empty, successful inventory', () => {
      const result = runBuiltCli(['detect', '--json'], home);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe('');
      expect(JSON.parse(result.stdout)).toEqual({
        schemaVersion: 1,
        kind: 'system-browser-discovery',
        hostSupported: false,
        target: {
          platform: process.platform, arch: process.arch, osRelease: expect.any(String),
        },
        observations: [],
      });
      expect(readdirSync(home)).toEqual([]);
    });
  }
});
