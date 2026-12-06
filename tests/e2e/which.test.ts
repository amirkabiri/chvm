import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runBuiltCli } from '../helpers/run-built-cli.js';
import { cleanupTestDir, createTestDir } from '../helpers/test-utils.js';

const versionLabel = '138.0.7204.185';
const revisionA = '1465706';
const revisionB = '1465707';
const mac = process.platform === 'darwin' && process.arch === 'arm64';
const windows = process.platform === 'win32' && process.arch === 'x64';
const onSupportedHost = mac || windows ? it : it.skip;

describe('chvm which (bundled CLI, offline)', () => {
  let temp: string;
  let home: string;

  beforeEach(() => {
    temp = createTestDir();
    home = join(temp, 'home with spaces');
    mkdirSync(home);
  });
  afterEach(() => cleanupTestDir(temp));

  function writeRegistry(path: string, extra = {}) {
    writeFileSync(join(home, 'installed.json'), JSON.stringify({
      [versionLabel]: { revision: revisionA, path },
      ...extra,
    }));
  }

  function fixture(nestedWindows = false, outsideInstalls = false) {
    const directory = join(home, outsideInstalls ? 'unmanaged' : 'installs', versionLabel + (mac ? '.app' : ''));
    const executable = mac
      ? join(directory, 'Contents', 'MacOS', 'Chromium')
      : nestedWindows ? join(directory, 'chrome-win', 'chrome.exe') : join(directory, 'chrome.exe');
    mkdirSync(dirname(executable), { recursive: true });
    writeFileSync(executable, 'path lookup fixture, not a browser', { mode: 0o755 });
    writeRegistry(directory);
    return { directory, executable: realpathSync.native(executable) };
  }

  onSupportedHost('returns only the absolute executable path and never creates storage', () => {
    const { executable } = fixture();
    for (const selector of [revisionA, versionLabel]) {
      const result = runBuiltCli(['which', selector], home);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe(executable + '\n');
      expect(result.stderr).toBe('');
    }
    expect(existsSync(join(home, 'available.json'))).toBe(false);
    expect(existsSync(join(home, 'profiles'))).toBe(false);
    expect(existsSync(join(home, 'tmp'))).toBe(false);
  });

  onSupportedHost('provides a stable JSON schema independent of the catalog', () => {
    const { executable } = fixture(windows);
    writeFileSync(join(home, 'available.json'), 'not JSON; should never be read');
    const result = runBuiltCli(['which', revisionA, '--provider', 'chromium-snapshot', '--json'], home);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toEqual({
      schemaVersion: 1,
      provider: 'chromium-snapshot',
      versionLabel,
      revision: revisionA,
      executablePath: executable,
    });
  });

  onSupportedHost('uses the installed revision even when its catalog label was remapped', () => {
    const { executable } = fixture();
    writeFileSync(join(home, 'available.json'), JSON.stringify([
      { version: versionLabel, chromium_main_branch_position: Number(revisionB), channel: 'Stable' },
    ]));
    const stored = runBuiltCli(['which', revisionA], home);
    expect(stored.status).toBe(0);
    expect(stored.stdout).toBe(executable + '\n');
    const missing = runBuiltCli(['which', revisionB], home);
    expect(missing.status).toBe(1);
    expect(missing.stdout).toBe('');
    expect(missing.stderr).toContain('No installed Chromium snapshot matches');
  });

  onSupportedHost('fails closed for stale, ambiguous, and unmanaged records', () => {
    const { directory } = fixture(false, true);
    mkdirSync(join(home, 'installs'));
    const unmanaged = runBuiltCli(['which', revisionA], home);
    expect(unmanaged.status).toBe(1);
    expect(unmanaged.stdout).toBe('');
    expect(unmanaged.stderr).toContain('outside the chvm installs directory');

    writeRegistry(join(home, 'installs', 'missing'));
    const stale = runBuiltCli(['which', revisionA], home);
    expect(stale.status).toBe(1);
    expect(stale.stdout).toBe('');
    expect(stale.stderr).toContain('missing or unreadable');

    writeRegistry(directory, { '139.0.0.1': { revision: revisionA, path: directory } });
    const ambiguous = runBuiltCli(['which', revisionA], home);
    expect(ambiguous.status).toBe(1);
    expect(ambiguous.stdout).toBe('');
    expect(ambiguous.stderr).toContain('Multiple installations');
  });

  onSupportedHost('accepts a legacy numeric key despite unrelated invalid receipts', () => {
    const { directory, executable } = fixture();
    const installedPath = join(home, 'installed.json');
    const registry = JSON.stringify({ junk: null, [revisionA]: { revision: revisionA, path: directory } });
    writeFileSync(installedPath, registry);
    const result = runBuiltCli(['which', revisionA, '--json'], home);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toEqual({
      schemaVersion: 1,
      provider: 'chromium-snapshot',
      versionLabel: revisionA,
      revision: revisionA,
      executablePath: executable,
    });
    expect(readFileSync(installedPath, 'utf8')).toBe(registry);
  });

  onSupportedHost('distinguishes malformed bytes, invalid registry shape, and invalid selected receipts', () => {
    fixture();
    const cases = [
      ['{', 'Could not read the installed Chromium registry'],
      ['null', 'Invalid installed Chromium registry'],
      [JSON.stringify({ [versionLabel]: { revision: Number(revisionA), path: 'irrelevant' } }), 'The installed Chromium record is invalid'],
    ];
    for (const [bytes, reason] of cases) {
      const installedPath = join(home, 'installed.json');
      writeFileSync(installedPath, bytes);
      const result = runBuiltCli(['which', versionLabel, '--json'], home);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain(reason);
      expect(readFileSync(installedPath, 'utf8')).toBe(bytes);
    }
  });

  onSupportedHost('rejects ambiguous receipt identities without emitting a path or rewriting data', () => {
    const { directory } = fixture();
    const encoded = JSON.stringify(directory);
    const installedPath = join(home, 'installed.json');
    const cases = [
      `{"${versionLabel}":{"revision":"${revisionA}","Revision":"${revisionB}","path":${encoded}}}`,
      `{"${versionLabel}":{"revision":"${revisionA}","path":${encoded},"path":${encoded}}}`,
      `{"${versionLabel}":{"revision":"${revisionA}","path":${encoded}},"${versionLabel}":{"revision":"${revisionA}","path":${encoded}}}`,
    ];
    for (const bytes of cases) {
      writeFileSync(installedPath, bytes);
      const result = runBuiltCli(['which', versionLabel, '--json'], home);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('Ambiguous installed Chromium registry identity');
      expect(result.stderr).not.toContain(directory);
      expect(readFileSync(installedPath, 'utf8')).toBe(bytes);
    }
  });

  onSupportedHost('does not resolve partial selectors', () => {
    fixture();
    const result = runBuiltCli(['which', 'latest'], home);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Provide an exact installed Chromium revision');
  });

  (process.platform !== 'win32' && process.getuid?.() !== 0 ? it : it.skip)(
    'reports a registry read failure when the home cannot be searched',
    () => {
      const path = join(home, 'installed.json');
      const bytes = '{"fixture":null}\n';
      writeFileSync(path, bytes);
      chmodSync(home, 0o000);
      try {
        const result = runBuiltCli(['which', revisionA], home);
        expect(result.status).toBe(1);
        expect(result.stdout).toBe('');
        expect(result.stderr).toBe('Error: Could not read the installed Chromium registry.\n');
      } finally {
        chmodSync(home, 0o700);
      }
      expect(readFileSync(path, 'utf8')).toBe(bytes);
    }
  );

  (mac || windows ? it.skip : it)('does not substitute a binary on unsupported hosts', () => {
    fixture();
    const result = runBuiltCli(['which', revisionA], home);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('support only macOS Apple Silicon and Windows x64');
  });

  it('rejects an unknown provider instead of substituting Chromium', () => {
    const result = runBuiltCli(['which', revisionA, '--provider', 'unknown-provider'], home);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Unsupported provider');
  });

  it('refuses to reuse or overwrite an installation at a different revision', () => {
    fixture();
    const installedPath = join(home, 'installed.json');
    const original = readFileSync(installedPath, 'utf8');
    writeFileSync(join(home, 'available.json'), JSON.stringify([
      { version: versionLabel, chromium_main_branch_position: Number(revisionB), channel: 'Stable' },
    ]));
    const result = runBuiltCli(['install', revisionB], home);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('records a different revision; refusing to replace it.');
    expect(readFileSync(installedPath, 'utf8')).toBe(original);
  });
});
