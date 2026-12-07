import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireLock } from '../../src/lib/lock.js';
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

  it('preserves all selected paths if remaining records would exceed the byte limit after encoding', () => {
    const selected = fixture(target);
    const numbers = Array.from({ length: 256 }, () => '1e9').join(',');
    const prefix = `{${JSON.stringify(target)}:${JSON.stringify(selected.entry)},"legacy":{"values":[${numbers}],"padding":"`;
    const suffix = '"}}';
    const padding = 8 * 1024 * 1024 - Buffer.byteLength(prefix + suffix, 'utf8');
    const original = prefix + 'x'.repeat(padding) + suffix;
    writeFileSync(registry, original);
    const result = runBuiltCli(['uninstall', target], home);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/installed\.json.*exceeds 8 MiB/);
    expect(readFileSync(registry, 'utf8')).toBe(original);
    expect(existsSync(join(home, 'chvm.lock.lock'))).toBe(false);
    for (const path of selected.dirs) {
      expect(readFileSync(join(path, 'fixture.txt'), 'utf8')).toBe(target);
    }
  });

  it('leaves the installed snapshot intact when a shorter milestone is not in the catalog', () => {
    const candidate = fixture(target);
    const original = JSON.stringify({ [target]: candidate.entry });
    writeFileSync(registry, original);
    writeFileSync(join(home, 'available.json'), JSON.stringify([
      { version: target, chromium_main_branch_position: 882387, channel: 'Canary' },
    ]));

    const result = runBuiltCli(['uninstall', '9'], home);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Version "9" is not installed.');
    expect(readFileSync(registry, 'utf8')).toBe(original);
    for (const dir of candidate.dirs) {
      expect(readFileSync(join(dir, 'fixture.txt'), 'utf8')).toBe(target);
    }
  });

  it('waits on the installer lock before removing an exact version', async () => {
    const selected = fixture(target);
    const untouched = fixture(other);
    const original = JSON.stringify({ [target]: selected.entry, [other]: untouched.entry });
    writeFileSync(registry, original);

    const canonicalHome = realpathSync(home);
    const lockDirectory = join(canonicalHome, 'chvm.lock.lock');
    const release = await acquireLock(canonicalHome, { timeout: 0 });
    let held = true;
    try {
      const { dev, ino } = statSync(lockDirectory, { bigint: true });
      const probe = join(home, 'observe lock collision.cjs');
      // Observe the real callback. Match the held directory's filesystem
      // identity rather than assuming the same canonical path spelling.
      writeFileSync(probe, `
        const fs = require('node:fs');
        const { basename } = require('node:path');
        const mkdir = fs.mkdir;
        globalThis.fetch = () => { throw new Error('Unexpected network request in uninstall test'); };
        let observed = false;
        fs.mkdir = function (path, ...args) {
          if (typeof path !== 'string' || basename(path).toLowerCase() !== 'chvm.lock.lock') {
            return mkdir.call(this, path, ...args);
          }
          const callback = args.pop();
          return mkdir.call(this, path, ...args, function (error, ...result) {
            if (!observed) {
              observed = true;
              let sameDirectory = false;
              let statError = null;
              try {
                const actual = fs.statSync(path, { bigint: true });
                sameDirectory = String(actual.dev) === ${JSON.stringify(dev.toString())} &&
                  String(actual.ino) === ${JSON.stringify(ino.toString())};
              } catch (error) {
                statError = error?.code || 'unknown';
              }
              process.send({ event: 'fixture lock mkdir', code: error?.code || null, sameDirectory, statError });
            }
            callback.call(this, error, ...result);
          });
        };
      `);
      const cli = fileURLToPath(new URL('../../dist/cli.cjs', import.meta.url));
      const child = spawn(process.execPath, ['--require', probe, cli, 'uninstall', target], {
        env: { ...process.env, CHVM_HOME: home, NO_COLOR: '1' },
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        timeout: 10_000,
        killSignal: 'SIGKILL',
      });
      let stderr = '';
      let childError: Error | undefined;
      child.stderr?.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      child.on('error', error => { childError = error; });
      const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => {
        child.once('close', (code, signal) => resolve({ code, signal }));
      });
      try {
        const first = await Promise.race([
          once(child, 'message').then(([message]: unknown[]) => ({ message })),
          closed.then(result => ({ result })),
        ]);
        if (!('message' in first)) {
          throw new Error(`CLI closed before observed contention: ${JSON.stringify(first.result)} ${childError ?? stderr}`);
        }
        expect(first.message).toEqual({
          event: 'fixture lock mkdir', code: 'EEXIST', sameDirectory: true, statError: null,
        });
        expect(existsSync(lockDirectory)).toBe(true);
        expect(readFileSync(registry, 'utf8')).toBe(original);
        for (const dir of selected.dirs) expect(readFileSync(join(dir, 'fixture.txt'), 'utf8')).toBe(target);
        for (const dir of untouched.dirs) expect(readFileSync(join(dir, 'fixture.txt'), 'utf8')).toBe(other);

        held = false; // A release callback must not be called twice.
        await release();

        expect(await closed).toEqual({ code: 0, signal: null });
        expect(childError).toBeUndefined();
        expect(stderr).toContain(`Uninstalled ${target}`);
        for (const dir of selected.dirs) expect(existsSync(dir)).toBe(false);
        for (const dir of untouched.dirs) expect(readFileSync(join(dir, 'fixture.txt'), 'utf8')).toBe(other);
        expect(JSON.parse(readFileSync(registry, 'utf8'))).toEqual({ [other]: untouched.entry });
        expect(existsSync(lockDirectory)).toBe(false);
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await closed;
      }
    } finally {
      if (held) await release();
    }
  });

  it('clears stale metadata when the version files are already missing', () => {
    const selected = fixture(target, false);
    writeFileSync(registry, JSON.stringify({ [target]: selected.entry }));

    const result = runBuiltCli(['uninstall', target], home);

    expect(result.status).toBe(0);
    expect(JSON.parse(readFileSync(registry, 'utf8'))).toEqual({});
  });

  it('keeps numeric legacy labels and .app receipts usable', () => {
    const revision = '882387';
    const path = join(home, 'installs', revision + '.app');
    mkdirSync(path, { recursive: true });
    writeFileSync(registry, JSON.stringify({ [revision]: { revision, path } }));

    const result = runBuiltCli(['uninstall', revision], home);

    expect(result.status).toBe(0);
    expect(existsSync(path)).toBe(false);
    expect(JSON.parse(readFileSync(registry, 'utf8'))).toEqual({});
  });

  it('selects the installed receipt for an exact revision despite catalog remapping', () => {
    const selected = fixture(target);
    const untouched = fixture(other);
    const differentRevision = { ...untouched.entry, revision: '882388' };
    writeFileSync(registry, JSON.stringify({ [target]: selected.entry, [other]: differentRevision }));
    writeFileSync(join(home, 'available.json'), JSON.stringify([
      { version: other, chromium_main_branch_position: 882387 },
    ]));

    const result = runBuiltCli(['uninstall', '882387'], home);

    expect(result.status).toBe(0);
    expect(result.stderr).toContain(`Uninstalled ${target}`);
    for (const dir of selected.dirs) expect(existsSync(dir)).toBe(false);
    for (const dir of untouched.dirs) {
      expect(readFileSync(join(dir, 'fixture.txt'), 'utf8')).toBe(other);
    }
  });

  it('does not need a valid catalog to remove an exact installed revision', () => {
    const cache = join(home, 'available.json');
    writeFileSync(cache, '[null]');
    const selected = fixture(target);
    writeFileSync(registry, JSON.stringify({ [target]: selected.entry }));

    const result = runBuiltCli(['uninstall', '882387'], home);

    expect(result.status).toBe(0);
    expect(result.stderr).toContain(`Uninstalled ${target}`);
    expect(readFileSync(cache, 'utf8')).toBe('[null]');
    expect(JSON.parse(readFileSync(registry, 'utf8'))).toEqual({});
  });

  it('refuses ambiguous numeric revisions but still accepts an exact dotted label', () => {
    const revision = '882387';
    const legacy = fixture(revision);
    const dotted = fixture(target);
    const original = JSON.stringify({ [revision]: legacy.entry, [target]: dotted.entry });
    writeFileSync(registry, original);

    const ambiguous = runBuiltCli(['uninstall', revision], home);

    expect(ambiguous.status).toBe(1);
    expect(ambiguous.stderr).toContain('Multiple installations record this revision.');
    expect(readFileSync(registry, 'utf8')).toBe(original);
    expect(existsSync(join(home, 'chvm.lock'))).toBe(false);
    for (const dir of [...legacy.dirs, ...dotted.dirs]) expect(existsSync(join(dir, 'fixture.txt'))).toBe(true);

    const exact = runBuiltCli(['uninstall', target], home);

    expect(exact.status).toBe(0);
    expect(JSON.parse(readFileSync(registry, 'utf8'))).toEqual({ [revision]: legacy.entry });
    for (const dir of dotted.dirs) expect(existsSync(dir)).toBe(false);
    for (const dir of legacy.dirs) expect(existsSync(join(dir, 'fixture.txt'))).toBe(true);
  });

  it('does not bypass a malformed same-key numeric receipt', () => {
    const revision = '882387';
    const legacy = fixture(revision);
    const dotted = fixture(target);
    const original = JSON.stringify({
      [revision]: { ...legacy.entry, revision: '882388' },
      [target]: dotted.entry,
    });
    writeFileSync(registry, original);

    const result = runBuiltCli(['uninstall', revision], home);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Invalid selected Chromium installation record.');
    expect(readFileSync(registry, 'utf8')).toBe(original);
    expect(existsSync(join(home, 'chvm.lock'))).toBe(false);
    for (const dir of [...legacy.dirs, ...dotted.dirs]) expect(existsSync(join(dir, 'fixture.txt'))).toBe(true);
  });

  it('accepts an explicitly configured home alias without redirecting managed descendants', () => {
    const aliasParent = createTestDir();
    const alias = join(aliasParent, 'configured home alias');
    try {
      symlinkSync(home, alias, process.platform === 'win32' ? 'junction' : 'dir');
      const selected = fixture(target);
      writeFileSync(registry, JSON.stringify({
        [target]: { ...selected.entry, path: join(alias, 'installs', target) },
      }));

      const result = runBuiltCli(['uninstall', target], alias);

      expect(result.status).toBe(0);
      for (const dir of selected.dirs) expect(existsSync(dir)).toBe(false);
      expect(JSON.parse(readFileSync(registry, 'utf8'))).toEqual({});
    } finally {
      cleanupTestDir(aliasParent);
    }
  });

  it.each(['92.0.4515.15', ''])('does not treat absent full version or empty selector (%s) as a catalog prefix', (query) => {
    const existing = fixture(target);
    const original = JSON.stringify({ [target]: existing.entry });
    writeFileSync(registry, original);
    writeFileSync(join(home, 'available.json'), JSON.stringify([
      { version: target, chromium_main_branch_position: 882387 },
    ]));

    const result = runBuiltCli(['uninstall', query], home);

    expect(result.status).toBe(1);
    expect(readFileSync(registry, 'utf8')).toBe(original);
    for (const dir of existing.dirs) expect(existsSync(dir)).toBe(true);
    expect(existsSync(join(home, 'chvm.lock'))).toBe(false);
  });

  it('refuses a selected receipt assigned to another managed installation', () => {
    const selected = fixture(target);
    const untouched = fixture(other);
    const original = JSON.stringify({
      [target]: { ...selected.entry, path: untouched.entry.path },
      [other]: untouched.entry,
    });
    writeFileSync(registry, original);

    const result = runBuiltCli(['uninstall', target], home);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Unsafe Chromium uninstall path.');
    expect(readFileSync(registry, 'utf8')).toBe(original);
    for (const dir of [...selected.dirs, ...untouched.dirs]) {
      expect(existsSync(join(dir, 'fixture.txt'))).toBe(true);
    }
    expect(existsSync(join(home, 'chvm.lock'))).toBe(false);
  });

  it('preflights all managed roots and refuses a redirected profile root', () => {
    const selected = fixture(target, false);
    mkdirSync(selected.dirs[0], { recursive: true });
    writeFileSync(join(selected.dirs[0], 'fixture.txt'), 'managed fixture');
    const separate = join(home, 'separate fixture');
    mkdirSync(join(separate, target), { recursive: true });
    const separateFile = join(separate, target, 'fixture.txt');
    writeFileSync(separateFile, 'unmanaged fixture');
    symlinkSync(separate, join(home, 'profiles'), process.platform === 'win32' ? 'junction' : 'dir');

    const original = JSON.stringify({ [target]: selected.entry });
    writeFileSync(registry, original);

    const result = runBuiltCli(['uninstall', target], home);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Unsafe Chromium uninstall path.');
    expect(readFileSync(separateFile, 'utf8')).toBe('unmanaged fixture');
    expect(readFileSync(join(selected.dirs[0], 'fixture.txt'), 'utf8')).toBe('managed fixture');
    expect(readFileSync(registry, 'utf8')).toBe(original);
    expect(existsSync(join(home, 'chvm.lock'))).toBe(false);
  });

  it('refuses a redirected final managed directory without altering other components', () => {
    const selected = fixture(target, false);
    const untouched = fixture(other);
    mkdirSync(dirname(selected.entry.path), { recursive: true });
    symlinkSync(untouched.entry.path, selected.entry.path, process.platform === 'win32' ? 'junction' : 'dir');
    mkdirSync(selected.dirs[1], { recursive: true });
    const original = JSON.stringify({ [target]: selected.entry, [other]: untouched.entry });
    writeFileSync(registry, original);

    const result = runBuiltCli(['uninstall', target], home);

    expect(result.status).toBe(1);
    expect(existsSync(selected.dirs[1])).toBe(true);
    expect(readFileSync(registry, 'utf8')).toBe(original);
    expect(existsSync(join(home, 'chvm.lock'))).toBe(false);
    for (const dir of untouched.dirs) expect(readFileSync(join(dir, 'fixture.txt'), 'utf8')).toBe(other);
  });

  it('refuses an invalid selected receipt before creating lock state', () => {
    const selected = fixture(target);
    const original = JSON.stringify({ [target]: { ...selected.entry, revision: null } });
    writeFileSync(registry, original);

    const result = runBuiltCli(['uninstall', target], home);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Invalid selected Chromium installation record.');
    expect(readFileSync(registry, 'utf8')).toBe(original);
    expect(existsSync(join(home, 'chvm.lock'))).toBe(false);
    for (const dir of selected.dirs) expect(existsSync(join(dir, 'fixture.txt'))).toBe(true);
  });

  it('does not write when the selected receipt identity is ambiguous', () => {
    const selected = fixture(target);
    const original = `{"${target}":{"path":${JSON.stringify(selected.entry.path)},"revision":"882387","Revision":"882388"}}`;
    writeFileSync(registry, original);

    const result = runBuiltCli(['uninstall', target, '--force'], home);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Ambiguous installed Chromium registry identity');
    expect(readFileSync(registry, 'utf8')).toBe(original);
    expect(existsSync(join(home, 'chvm.lock'))).toBe(false);
    for (const dir of selected.dirs) expect(existsSync(join(dir, 'fixture.txt'))).toBe(true);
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
