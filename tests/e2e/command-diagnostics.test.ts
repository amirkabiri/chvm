import { afterEach, describe, expect, it } from '@jest/globals';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readRecentCommandDiagnostics } from '../../src/lib/command-diagnostics.js';
import { localLinuxDiagnosticPath } from '../../src/lib/command-diagnostics-mounts.js';
import { catalogPath, getManifestTarget } from '../../src/lib/chromium-catalog-target.js';

const cli = resolve('dist/cli.cjs');
const homes: string[] = [];
const fixturePath = join(realpathSync.native(tmpdir()), 'chvm-diagnostics-cli-test-inert', 'command-diagnostics');
const fixtureCanStore = process.platform === 'linux' && localLinuxDiagnosticPath(fixturePath);
const setup = () => {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'chvm-diagnostics-cli-test-')));
  homes.push(home);
  const preload = join(home, 'mock.cjs');
  // Keep this valid even on the transport hotfix by using an offline cached
  // catalog for success. A request is never needed by either fixture.
  writeFileSync(preload, `
    globalThis.fetch = () => { throw new Error('unexpected-network'); };
    require('node:https').request = () => { throw new Error('unexpected-Sentry'); };
    if (process.env.CHVM_TEST_CRASH_DIAGNOSTICS === '1') {
      const fs = require('node:fs');
      const previousRename = fs.renameSync;
      fs.renameSync = function (source, target) {
        if (String(source).endsWith('.json.pending')) process.kill(process.pid, 'SIGKILL');
        return previousRename.call(this, source, target);
      };
    }
    const fsp = require('node:fs/promises');
    const previousOpen = fsp.open;
    fsp.open = async function (path, ...options) {
      if (typeof path === 'string' && require('node:path').basename(path).startsWith('available.')) {
        await new Promise(resolve => setTimeout(resolve, 175));
      }
      return previousOpen.call(this, path, ...options);
    };
  `);
  const env = { ...process.env, CHVM_HOME: home, CHVM_ERROR_REPORTING: '0', NO_COLOR: '1' };
  const compute = (args: string[]) => ['--require', preload, cli, ...args];
  const runWithEnv = (childEnv: NodeJS.ProcessEnv, ...args: string[]) =>
    spawnSync(process.execPath, compute(args), { env: childEnv, encoding: 'utf8', timeout: 6000 });
  const runFromHome = (selectedHome: string, ...args: string[]) =>
    runWithEnv({ ...env, CHVM_HOME: selectedHome }, ...args);
  const run = (...args: string[]) => runFromHome(home, ...args);
  const detectForDiagnostics = () => {
    if (process.platform !== 'win32') return run('detect', '--json');
    // Keep this test about the CLI envelope and storage, not real Edge
    // signature verification on the runner. Native discovery has its own canary.
    const windowsRoots = new Set(['programfiles(x86)', 'programfiles', 'programw6432']);
    const withoutEdgeRoots = Object.fromEntries(
      Object.entries(env).filter(([key]) => !windowsRoots.has(key.toLowerCase())),
    );
    return runWithEnv(withoutEdgeRoots, 'detect', '--json');
  };
  const concurrent = (...args: string[]) => new Promise<{ status: number | null; stderr: string }>((complete, fail) => {
    const p = spawn(process.execPath, compute(args), { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (content: string) => { stderr += content; });
    p.once('error', fail);
    p.once('close', status => complete({ status, stderr }));
  });
  const crash = (...args: string[]) =>
    spawnSync(process.execPath, compute(args), {
      env: { ...env, CHVM_TEST_CRASH_DIAGNOSTICS: '1' }, encoding: 'utf8', timeout: 6000,
    });
  return { home, run, runFromHome, concurrent, crash, detectForDiagnostics };
};
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });

describe('real built CLI command diagnostics', () => {
  it('does not persist internal, parser or read-only commands or alter JSON output', () => {
    const { home, run, detectForDiagnostics } = setup();
    const list = run('ls', '--json');
    expect(list.status).toBe(0);
    expect(JSON.parse(list.stdout)).toEqual({ installed: {}, available: [] });
    expect(run('which', 'not-a-browser').status).toBe(1);
    const detected = detectForDiagnostics();
    expect(detected.error).toBeUndefined();
    expect(detected.status).toBe(0);
    const discovery = JSON.parse(detected.stdout);
    expect(discovery.kind).toBe('system-browser-discovery');
    if (process.platform === 'win32' && process.arch === 'x64') {
      expect(discovery.observations).toEqual([
        { provider: 'edge-system', state: 'unverified', reasons: ['path-unreadable'] },
      ]);
    }
    expect(run('upgrade', '--help').status).toBe(0);
    expect(run('feedback').status).toBe(1);
    expect(run('research', 'install', 'unexpected').status).toBe(1);
    expect(run('update', '--not-real').status).toBe(1);
    const hiddenWorker = run('--__chvm_release_notice_worker_v1', 'untrusted-ticket');
    expect(hiddenWorker.status).toBe(0);
    expect(hiddenWorker.stdout).toBe('');
    expect(hiddenWorker.stderr).toBe('');
    expect(existsSync(join(home, 'command-diagnostics'))).toBe(false);
  });

  it('does not create a browser home to log an upgrade', () => {
    const { home, runFromHome } = setup();
    const missing = join(home, 'not-a-browser-home');
    const result = runFromHome(missing, 'upgrade');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Cannot prove which package manager');
    expect(existsSync(missing)).toBe(false);
  });

  const localLinux = process.platform === 'linux' &&
    (process.env.GITHUB_ACTIONS === 'true' || fixtureCanStore) ? it : it.skip;
  localLinux('records a real timed update success and forced open failure without persisting raw selectors', () => {
    const { home, run } = setup();
    const target = getManifestTarget();
    if (!target) throw new Error('Unsupported diagnostics test host');
    const marker = 'private-browser-selector?t=secret';
    const cache = catalogPath(home, target);
    writeFileSync(cache, JSON.stringify([{ version: '138.0.7204.185', chromium_main_branch_position: 1465706, channel: 'Stable' }]));
    const past = new Date(Date.now() - 1000);
    utimesSync(cache, past, past);
    // A supported fresh catalog is complete without fetch; validate separately
    // from open's explicit process.exit(1).
    const update = run('update');
    expect(update.status).toBe(0);
    expect(update.stdout).toMatch(/Using cached list/);
    const opened = run('open', marker);
    expect(opened.status).toBe(1);
    expect(opened.stderr).toMatch(/Error:/);
    const rows = readRecentCommandDiagnostics(home);
    expect(rows).toHaveLength(2);
    expect(rows.find(row => row.command === 'update')?.elapsedMs).toBeGreaterThanOrEqual(100);
    expect(rows).toEqual(expect.arrayContaining([
      { v: 1, command: 'update', outcome: 'ok', elapsedMs: expect.any(Number) },
      { v: 1, command: 'open', outcome: 'command-failed', elapsedMs: expect.any(Number) },
    ]));
    for (let index = 0; index < 2; index++) {
      const data = readFileSync(join(home, 'command-diagnostics', 'slot-' + index + '.json'), 'utf8');
      expect(data).not.toContain(marker);
      expect(data).not.toContain(home);
      expect(JSON.parse(data).elapsedMs % 100).toBe(0);
    }
  });

  localLinux('records a handled upgrade refusal without capturing package-manager or path details', () => {
    const { home, run } = setup();
    const result = run('upgrade');
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Cannot prove which package manager');
    expect(readRecentCommandDiagnostics(home)).toEqual([
      { v: 1, command: 'upgrade', outcome: 'command-failed', elapsedMs: expect.any(Number) },
    ]);
    const body = readFileSync(join(home, 'command-diagnostics', 'slot-0.json'), 'utf8');
    expect(body).not.toContain(home);
    expect(body).not.toContain('Cannot prove');
  });

  const noStorage = !fixtureCanStore && !(process.platform === 'linux' &&
    process.env.GITHUB_ACTIONS === 'true') ? it : it.skip;
  noStorage('does not create diagnostics for tracked commands on an unsupported platform or mount', () => {
    const { home, run } = setup();
    expect(run('upgrade').status).toBe(1);
    expect(readRecentCommandDiagnostics(home)).toEqual([]);
    expect(existsSync(join(home, 'command-diagnostics'))).toBe(false);
  });

  const darwin = process.platform === 'darwin' ? it : it.skip;
  darwin('declines history on a synthetic macOS directory with mode 0700 and an extended ACL', () => {
    const { home, run } = setup();
    const directory = join(home, 'command-diagnostics');
    mkdirSync(directory, { mode: 0o700 });
    execFileSync('/bin/chmod', ['+a', 'everyone allow list,search,readattr', directory]);
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    expect(execFileSync('/bin/ls', ['-lde', directory], { encoding: 'utf8' })).toMatch(/everyone allow/);
    const existing = join(directory, 'slot-0.json');
    const before = '{"v":1,"command":"update","outcome":"ok","elapsedMs":200}\n';
    writeFileSync(existing, before, { mode: 0o600 });
    expect(run('upgrade').status).toBe(1);
    expect(readRecentCommandDiagnostics(home)).toEqual([]);
    expect(readdirSync(directory)).toEqual(['slot-0.json']);
    expect(readFileSync(existing, 'utf8')).toBe(before);
  });

  localLinux('leaves a bounded unreadable-as-history staging file after a hard stop and continues in another slot', () => {
    const { home, run, crash } = setup();
    for (let index = 0; index < 2; index++) {
      const result = crash('open', 'no-catalog');
      expect(result.signal).toBe('SIGKILL');
    }
    expect(readRecentCommandDiagnostics(home)).toEqual([]);
    expect(run('open', 'no-catalog').status).toBe(1);
    expect(readRecentCommandDiagnostics(home)).toHaveLength(1);
    const directory = join(home, 'command-diagnostics');
    const files = readdirSync(directory);
    expect(files).toHaveLength(3);
    expect(files.filter(name => name.endsWith('.pending'))).toHaveLength(2);
    expect(files.every(name => statSync(join(directory, name)).size <= 256)).toBe(true);
  });

  localLinux('preserves isolated complete rows when several actual CLI processes exit concurrently', async () => {
    const { home, concurrent } = setup();
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => concurrent('open', 'not-a-browser-' + i)));
    for (const result of results) {
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/^Error:/m);
      expect(result.stderr).not.toContain('MODULE_NOT_FOUND');
    }
    const rows = readRecentCommandDiagnostics(home);
    expect(rows).toHaveLength(8);
    expect(rows.every(row => row.command === 'open' && row.outcome === 'command-failed')).toBe(true);
  }, 10_000);
});
