import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBuiltCli } from '../helpers/run-built-cli.js';
import { cleanupTestDir, createTestDir } from '../helpers/test-utils.js';

describe('chvm open (bundled CLI, offline)', () => {
  let home: string;

  beforeEach(() => {
    home = createTestDir();
    writeFileSync(
      join(home, 'available.json'),
      JSON.stringify([
        { version: '92.0.4515.159', chromium_main_branch_position: null, channel: 'Stable' },
      ])
    );
  });
  afterEach(() => cleanupTestDir(home));

  it('reports the missing snapshot once without recording an installation', () => {
    const result = runBuiltCli(['open', '92'], home);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('No Chromium snapshot revision is available for 92.0.4515.159.');
    expect(result.stderr.match(/Error:/g)).toHaveLength(1);
    expect(existsSync(join(home, 'installed.json'))).toBe(false);
  });

  const version = '92.0.4515.159';
  const oldRevision = 885287;
  const newRevision = 885288;

  function writeRegistry() {
    const path = join(home, 'installs', 'missing-browser');
    const file = join(home, 'installed.json');
    writeFileSync(file, JSON.stringify({ [version]: { path, revision: String(oldRevision) } }));
    return file;
  }

  it('selects an installed exact revision without a catalog, stopping at the missing executable', () => {
    writeRegistry();
    rmSync(join(home, 'available.json'));
    const result = runBuiltCli(['open', String(oldRevision)], home);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('Opening Chromium ' + version);
    expect(result.stdout).not.toContain('Installing');
    // A deliberately absent binary prevents GUI launch on supported hosts.
    expect(result.stderr).toMatch(/executable not found|chrome\.exe not found|Unsupported platform/);
  });

  it('refuses to open the stale installation when the catalog remaps its label', () => {
    const file = writeRegistry();
    const original = readFileSync(file, 'utf8');
    writeFileSync(join(home, 'available.json'), JSON.stringify([
      { version, chromium_main_branch_position: newRevision, channel: 'Stable' },
    ]));
    const result = runBuiltCli(['open', String(newRevision)], home);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('records a different revision');
    expect(result.stdout).not.toContain('Opening Chromium');
    expect(readFileSync(file, 'utf8')).toBe(original);
  });

  it('does not reinterpret an exact revision when the catalog changes before install', () => {
    writeFileSync(join(home, 'available.json'), JSON.stringify([
      { version, chromium_main_branch_position: oldRevision, channel: 'Stable' },
    ]));
    const preload = join(home, 'replace-second-catalog-read.cjs');
    // Only change the subprocess fixture, never the real catalog or network.
    writeFileSync(preload, [
      "const fs = require('node:fs/promises');",
      "const path = require('node:path');",
      "const previous = fs.readFile; let reads = 0;",
      "fs.readFile = (file, ...args) => typeof file === 'string' &&",
      "  path.basename(file) === 'available.json' && ++reads === 2",
      "  ? Promise.resolve(" + JSON.stringify(JSON.stringify([
        { version: oldRevision + '.0.0.1', chromium_main_branch_position: newRevision, channel: 'Stable' },
      ])) + ") : previous(file, ...args);",
      "globalThis.fetch = async () => { throw new Error('unexpected network'); };",
    ].join('\n'));
    const cli = fileURLToPath(new URL('../../dist/cli.cjs', import.meta.url));
    const result = spawnSync(process.execPath, ['--require', preload, cli, 'open', String(oldRevision)], {
      encoding: 'utf8',
      env: { ...process.env, CHVM_HOME: home, NO_COLOR: '1' },
      timeout: 10_000,
    });
    if (result.error) throw result.error;
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Version "' + oldRevision + '" not found');
    expect(result.stdout).not.toContain('Opening Chromium');
    expect(existsSync(join(home, 'installed.json'))).toBe(false);
  });
});
