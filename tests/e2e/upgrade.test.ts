import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTestDir, createTestDir } from '../helpers/test-utils.js';

type Manager = 'npm' | 'pnpm' | 'yarn';
type Scope = 'global' | 'local';
const original = '1.12.1';
const upgraded = '9.8.7';
const packageJson = {
  name: 'chvm',
  version: original,
  bin: { chvm: './dist/cli.cjs' },
};
const bundled = fileURLToPath(new URL('../../dist/cli.cjs', import.meta.url));

describe('chvm upgrade (bundled CLI, no actual package-manager process or network)', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = realpathSync(createTestDir());
  });
  afterEach(() => cleanupTestDir(tmp));

  function fixture(
    manager: Manager,
    scope: Scope,
    managerVersion: string,
    registryLatest = upgraded,
    aliasedParent = false
  ) {
    const owner = join(tmp, 'project path');
    const outsider = join(tmp, 'other project');
    const bin = join(tmp, 'tools');
    const home = join(tmp, 'browser data');
    const registry = join(home, 'installed.json');
    const legacy =
      manager === 'pnpm' &&
      scope === 'global' &&
      managerVersion.startsWith('10.');
    const sandboxGlobal = legacy
      ? join(tmp, 'global', '5')
      : join(tmp, 'global');
    const packageRoot =
      scope === 'local'
        ? join(owner, 'node_modules', 'chvm')
        : legacy
          ? join(sandboxGlobal, '.pnpm', 'chvm@1.12.1', 'node_modules', 'chvm')
          : join(sandboxGlobal, 'node_modules', 'chvm');
    const entry = join(packageRoot, 'dist', 'cli.cjs');
    const alias = join(tmp, 'alias');
    const aliasedScope = scope === 'local' ? owner : sandboxGlobal;
    const aliasPath = (path: string) =>
      aliasedParent ? join(alias, relative(aliasedScope, path)) : path;
    const receipt = join(packageRoot, 'package.json');
    const trace = join(tmp, 'trace.jsonl');
    const eventFile = join(tmp, 'events.jsonl');
    const project = join(owner, 'package.json');
    const source =
      '{ "name": "fixture", "devDependencies": { "chvm": "~1.12.1", "other": "1.0.0" } }\n';

    for (const dir of [owner, outsider, bin, home, dirname(entry)])
      mkdirSync(dir, { recursive: true });
    if (aliasedParent) symlinkSync(aliasedScope, alias, 'junction');
    let invokeEntry = scope === 'local' ? aliasPath(entry) : entry;
    if (aliasedParent && scope === 'local' && process.platform !== 'win32') {
      const shimDir = join(owner, 'node_modules', '.bin');
      mkdirSync(shimDir);
      const shim = join(shimDir, 'chvm');
      symlinkSync(entry, shim);
      invokeEntry = aliasPath(shim);
    }
    writeFileSync(registry, 'keep');
    writeFileSync(project, source);
    writeFileSync(receipt, JSON.stringify(packageJson));
    writeFileSync(
      join(outsider, 'package.json'),
      '{"name":"different-project","dependencies":{"chvm":"1.0.0"}}\n'
    );
    copyFileSync(bundled, entry);
    if (legacy) {
      mkdirSync(join(sandboxGlobal, 'node_modules'), { recursive: true });
      symlinkSync(
        packageRoot,
        join(sandboxGlobal, 'node_modules', 'chvm'),
        'junction'
      );
    }
    const marker = {
      npm: ['package-lock.json', '.package-lock.json'],
      pnpm: ['pnpm-lock.yaml', '.modules.yaml'],
      yarn: [
        'yarn.lock',
        managerVersion.startsWith('1.') ? '.yarn-integrity' : '.yarn-state.yml',
      ],
    }[manager];
    if (scope === 'local') {
      writeFileSync(join(owner, marker[0]!), '');
      writeFileSync(
        join(owner, 'node_modules', marker[1]!),
        manager === 'npm'
          ? JSON.stringify({
              packages: {
                'node_modules/chvm': {
                  version: original,
                  resolved: 'https://registry.npmjs.org/chvm/-/chvm-1.12.1.tgz',
                },
              },
            })
          : ''
      );
    }

    const command = join(
      bin,
      manager + (process.platform === 'win32' ? '.exe' : '')
    );
    writeFileSync(command, 'This mock is never executed.');
    if (process.platform !== 'win32') chmodSync(command, 0o700);

    const injection = join(tmp, 'offline-manager.cjs');
    writeFileSync(
      injection,
      `
const cp = require('node:child_process');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
if (process.env.TEST_PNPM_NOW !== undefined) {
  const clock = Date.parse(process.env.TEST_PNPM_NOW);
  if (!Number.isFinite(clock)) throw new Error('invalid fixture clock');
  Date.now = () => clock;
}
require('node:https').request = (address, _options, done) => {
  const url = new URL(String(address));
  if (url.origin !== 'https://o4504731452833792.ingest.us.sentry.io' ||
      url.pathname !== '/api/4512573981065216/envelope/') throw new Error('Fixture refuses unexpected HTTPS');
  const req = new EventEmitter();
  req.end = body => {
    fs.appendFileSync(process.env.CHVM_UPGRADE_TEST_EVENTS, Buffer.from(body).toString() + '\\n');
    const response = new EventEmitter();
    response.statusCode = 200;
    response.resume = () => process.nextTick(() => response.emit('end'));
    done(response);
  };
  return req;
};
const spec = ${JSON.stringify({
        command,
        owner,
        scope,
        managerVersion,
        receipt,
        project,
        trace,
        packageRoot: scope === 'global' ? aliasPath(packageRoot) : packageRoot,
        registryLatest,
        sandboxGlobal:
          scope === 'global' ? aliasPath(sandboxGlobal) : sandboxGlobal,
      })};
cp.spawnSync = (command, args, opts) => {
  if (command !== spec.command || opts.shell !== false) throw new Error('unexpected command');
  fs.appendFileSync(spec.trace, JSON.stringify({ args, cwd: opts.cwd,
    scripts: opts.env.YARN_ENABLE_SCRIPTS, corepack: opts.env.COREPACK_ENABLE_NETWORK }) + '\\n');
  const ok = stdout => ({ status: 0, stdout: stdout + '\\n', stderr: '' });
  const result = v => ok(JSON.stringify(v));
  if (args[0] === '--version') return ok(spec.managerVersion);
  if (args[0] === 'root') {
    if (opts.env.FAIL_GLOBAL_PROBE) return { status: 1, stdout: '', stderr: 'unavailable' };
    return ok(spec.sandboxGlobal + require('node:path').sep + 'node_modules');
  }
  if (args[0] === 'list') return result([{ dependencies: { chvm: { from: 'chvm', path: spec.packageRoot } } }]);
  if (args[0] === 'global' && args[1] === 'dir') {
    if (opts.env.FAIL_GLOBAL_PROBE) return { status: 1, stdout: '', stderr: 'unavailable' };
    return ok(spec.sandboxGlobal);
  }
  if (args[0] === 'config') return ok({
    minimumReleaseAge: opts.env.TEST_PNPM_MINIMUM_AGE,
    'minimum-release-age': opts.env.TEST_PNPM_MINIMUM_AGE,
    referenceTime: opts.env.TEST_PNPM_REFERENCE,
  }[args[2]] ?? 'undefined');
  if (args[0] === 'view' && args[2] === 'time') return result({
    [spec.registryLatest]: opts.env.TEST_PNPM_PUBLISHED ?? '2025-01-01T00:00:00Z',
  });
  if (args[0] === 'view') return result(spec.registryLatest);
  if (args[0] === 'info') return result({ type: 'inspect', data: spec.registryLatest });
  if (args[0] === 'npm' && args[1] === 'info') {
    return result(args.includes('version') ? { version: spec.registryLatest } :
      { 'dist-tags': { latest: spec.registryLatest } });
  }
  if (['add','install'].includes(args[0]) || (args[0]==='global' && args[1]==='add')) {
    if (opts.env.FAIL_TEST_UPGRADE) return { status: 2, stdout: '', stderr: 'secret auth header' };
    if (opts.env.FAIL_TEST_PNPM_AGE) return {
      status: 1, stdout: 'ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION fixture-private details', stderr: '',
    };
    if (opts.env.FAIL_TEST_PNPM_STORE) return {
      status: 1, stdout: 'ERR_PNPM_UNEXPECTED_VIRTUAL_STORE fixture-private store path', stderr: '',
    };
    const pkg = JSON.parse(fs.readFileSync(spec.receipt, 'utf8'));
    const next = args.includes('chvm@latest') && opts.env.RACE_TEST_LATEST
      ? '9.8.8' : spec.registryLatest;
    fs.writeFileSync(spec.receipt, JSON.stringify({ ...pkg, version: next }));
    if (spec.scope === 'local') {
      const current = JSON.parse(fs.readFileSync(spec.project, 'utf8'));
      current.devDependencies.chvm = '~' + next;
      fs.writeFileSync(spec.project, JSON.stringify(current));
    }
    return ok('simulated install');
  }
  throw new Error('unexpected args');
};
`
    );
    function run(env: Record<string, string> = {}) {
      return spawnSync(
        process.execPath,
        ['--require', injection, invokeEntry, 'upgrade'],
        {
          cwd: outsider,
          env: {
            ...process.env,
            PATH: bin,
            CHVM_HOME: home,
            CHVM_ERROR_REPORTING: '0',
            CHVM_UPGRADE_TEST_EVENTS: eventFile,
            NODE_USE_ENV_PROXY: '0',
            no_proxy: 'o4504731452833792.ingest.us.sentry.io',
            NO_PROXY: 'o4504731452833792.ingest.us.sentry.io',
            // A package-manager hint from random shell state must be ignored.
            npm_config_user_agent: 'unrelated/99.0.0',
            ...env,
          },
          encoding: 'utf8',
          timeout: 10_000,
        }
      );
    }
    const calls = () =>
      existsSync(trace)
        ? readFileSync(trace, 'utf8')
            .trim()
            .split('\n')
            .map(
              line =>
                JSON.parse(line) as {
                  args: string[];
                  cwd: string;
                  scripts: string;
                  corepack: string;
                }
            )
        : [];
    return {
      run, calls, entry, owner, receipt, project, registry, source, eventFile,
    };
  }

  it.each<[Manager, Scope, string]>([
    ['npm', 'local', '11.21.3'],
    ['pnpm', 'global', '10.14.0'],
  ])(
    'proves %s %s ownership through an aliased directory',
    (manager, scope, version) => {
      const f = fixture(manager, scope, version, upgraded, true);
      const result = f.run();
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(`(${manager}, ${scope})`);
      expect(readFileSync(f.registry, 'utf8')).toBe('keep');
    }
  );

  it.each<[Manager, Scope, string]>([
    ['npm', 'local', '11.21.3'],
    ['npm', 'global', '11.21.3'],
    ['pnpm', 'local', '11.25.0'],
    ['pnpm', 'global', '11.25.0'],
    ['pnpm', 'global', '10.14.0'],
    ['yarn', 'local', '1.22.22'],
    ['yarn', 'global', '1.22.22'],
    ['yarn', 'local', '4.12.0'],
  ])('uses %s, %s with manager version %s', (manager, scope, version) => {
    const f = fixture(manager, scope, version);
    const result = f.run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      `Upgraded chvm ${original} → ${upgraded} (${manager}, ${scope})`
    );
    const calls = f
      .calls()
      .filter(
        call =>
          ['add', 'install'].includes(call.args[0] ?? '') ||
          call.args[1] === 'add'
      );
    expect(calls).toHaveLength(1);
    if (manager === 'pnpm' || version === '4.12.0')
      expect(calls[0]?.args).toContain(
        scope === 'local' ? 'chvm@~9.8.7' : 'chvm@9.8.7'
      );
    expect(calls[0]?.scripts).toBe('false');
    expect(calls[0]?.corepack).toBe('0');
    expect(calls[0]?.args).toContain(
      version === '4.12.0' ? '--mode=skip-build' : '--ignore-scripts'
    );
    expect(readFileSync(f.registry, 'utf8')).toBe('keep');
    if (scope === 'local') {
      expect(calls[0]?.cwd).toBe(f.owner);
      expect(
        JSON.parse(readFileSync(f.project, 'utf8')).devDependencies
      ).toEqual({ chvm: '~9.8.7', other: '1.0.0' });
    }
  });

  it.each<['npm' | 'yarn', string]>([
    ['npm', '11.21.3'],
    ['yarn', '1.22.22'],
  ])(
    'does not follow a moved dist-tag after verifying %s',
    (manager, version) => {
      const f = fixture(manager, 'local', version);
      const response = f.run({ RACE_TEST_LATEST: '1' });
      expect(response.status).toBe(0);
      expect(f.calls().flatMap(c => c.args)).toContain('chvm@9.8.7');
      expect(f.calls().flatMap(c => c.args)).not.toContain('chvm@latest');
      expect(JSON.parse(readFileSync(f.receipt, 'utf8')).version).toBe('9.8.7');
    }
  );

  it('does not reinterpret a Yarn deployment as a local project when its global probe fails', () => {
    const f = fixture('yarn', 'global', '1.22.22');
    const global = dirname(dirname(dirname(f.receipt)));
    const manifest = join(global, 'package.json');
    const original = '{"dependencies":{"chvm":"1.12.1"}}';
    writeFileSync(manifest, original);
    writeFileSync(join(global, 'yarn.lock'), '');
    writeFileSync(join(global, 'node_modules', '.yarn-integrity'), '');
    expect(f.run({ FAIL_GLOBAL_PROBE: '1' }).status).toBe(1);
    expect(f.calls().flatMap(c => c.args)).not.toContain('add');
    expect(readFileSync(manifest, 'utf8')).toBe(original);
  });

  const policyClock = {
    TEST_PNPM_NOW: '2026-04-01T08:00:00.000Z',
    TEST_PNPM_PUBLISHED: '2026-04-01T11:00:00.123+03:30',
  };

  function expectPnpmAgeRefusal(
    env: Record<string, string>,
    message: string
  ): string {
    const f = fixture('pnpm', 'global', '12.21.0');
    const response = f.run({ ...policyClock, ...env });
    expect(response.status).toBe(1);
    expect(response.stderr).toContain(message);
    expect(f.calls().some(call => call.args[0] === 'add')).toBe(false);
    expect(JSON.parse(readFileSync(f.receipt, 'utf8')).version).toBe(original);
    expect(readFileSync(f.registry, 'utf8')).toBe('keep');
    return response.stderr;
  }

  it.each(['1440', 'undefined'])(
    'refuses pnpm release-age %s and reports the verified UTC retry time',
    minimumAge => {
      expectPnpmAgeRefusal(
        { TEST_PNPM_MINIMUM_AGE: minimumAge },
        'Earliest retry (UTC): 2026-04-02T07:30:00.123Z.'
      );
    }
  );

  it.each(['2026-04-01', '2026-04-01T07:45:00Z', '2026-04-01T08:15:00Z'])(
    'explains that waiting cannot overcome pnpm’s early fixed reference %s',
    reference => {
      const stderr = expectPnpmAgeRefusal(
        { TEST_PNPM_MINIMUM_AGE: '60', TEST_PNPM_REFERENCE: reference },
        'Waiting alone won’t make this version eligible'
      );
      expect(stderr).not.toContain('Earliest retry');
    }
  );

  it('reports the earliest UTC retry when a future reference permits waiting', () => {
    expectPnpmAgeRefusal(
      { TEST_PNPM_MINIMUM_AGE: '60', TEST_PNPM_REFERENCE: '2026-04-01T09:00:00Z' },
      'Earliest retry (UTC): 2026-04-01T08:30:00.123Z.'
    );
  });

  it('accepts pnpm’s exact eligibility boundary without a timing margin', () => {
    const f = fixture('pnpm', 'global', '12.21.0');
    const boundary = '2026-04-01T08:30:00.123Z';
    const response = f.run({
      ...policyClock,
      TEST_PNPM_MINIMUM_AGE: '60',
      TEST_PNPM_REFERENCE: boundary,
      TEST_PNPM_NOW: boundary,
    });
    expect(response.status).toBe(0);
    expect(f.calls().filter(call => call.args[0] === 'add')).toHaveLength(1);
    expect(JSON.parse(readFileSync(f.receipt, 'utf8')).version).toBe(upgraded);
  });

  it.each<[Record<string, string>]>([
    [{ TEST_PNPM_PUBLISHED: '+275760-09-12T23:59:30.000Z', TEST_PNPM_MINIMUM_AGE: '1' }],
    [{ TEST_PNPM_MINIMUM_AGE: String(Number.MAX_SAFE_INTEGER) }],
  ])('keeps neutral pnpm wording if the retry date is out of range: %j', env => {
    const stderr = expectPnpmAgeRefusal(env, 'Try again when the release is eligible.');
    expect(stderr).not.toContain('Earliest retry');
  });

  it.each<[Record<string, string>]>([
    [{ TEST_PNPM_PUBLISHED: '2026-04-01T08:00:00' }],
    [{ TEST_PNPM_REFERENCE: '2026-04-01T08:00:00' }],
  ])('keeps neutral pnpm wording for timezone-ambiguous inputs: %j', env => {
    const stderr = expectPnpmAgeRefusal(env, 'Try again when the release is eligible.');
    expect(stderr).not.toContain('Earliest retry');
    expect(stderr).not.toContain('Waiting alone');
  });

  it.each<[Record<string, string>]>([
    [{ TEST_PNPM_PUBLISHED: 'not a verified date' }],
    [{ TEST_PNPM_REFERENCE: 'not a verified date' }],
  ])('preserves the pnpm verification refusal on invalid dates: %j', env => {
    const stderr = expectPnpmAgeRefusal(
      env, 'Could not verify that the latest chvm meets pnpm’s release-age policy.'
    );
    expect(stderr).not.toContain('Earliest retry');
  });

  it('preserves the pnpm settings refusal on unsafe minimum ages', () => {
    expectPnpmAgeRefusal(
      { TEST_PNPM_MINIMUM_AGE: String(Number.MAX_SAFE_INTEGER + 1) },
      'Could not verify pnpm release-age settings.'
    );
  });

  it('keeps the pnpm native refusal neutral without verified retry evidence', () => {
    const f = fixture('pnpm', 'global', '12.21.0');
    const response = f.run({ FAIL_TEST_PNPM_AGE: '1' });
    expect(response.status).toBe(1);
    expect(response.stderr).toContain('Try again when the release is eligible.');
    expect(response.stderr).not.toContain('Earliest retry');
    expect(response.stderr).not.toContain('fixture-private details');
    expect(f.calls().filter(call => call.args[0] === 'add')).toHaveLength(1);
    expect(JSON.parse(readFileSync(f.receipt, 'utf8')).version).toBe(original);
  });

  it('refuses conflicting lockfiles without querying or updating a registry', () => {
    const f = fixture('npm', 'local', '11.21.3');
    writeFileSync(join(f.owner, 'yarn.lock'), '');
    const response = f.run();
    expect(response.status).toBe(1);
    expect(f.calls().flatMap(c => c.args)).not.toContain('chvm@latest');
    expect(f.calls().flatMap(c => c.args)).not.toContain('view');
    expect(readFileSync(f.project, 'utf8')).toBe(f.source);
  });

  it.each(['1.12.1', '1.12.0', '2.0.0-beta.0'])(
    'does not install registry latest %s if no stable upgrade exists',
    version => {
      const f = fixture('npm', 'local', '11.21.3', version);
      const response = f.run();
      expect(response.status).toBe(version === original ? 0 : 1);
      expect(f.calls().flatMap(c => c.args)).not.toContain('chvm@latest');
      expect(readFileSync(f.project, 'utf8')).toBe(f.source);
    }
  );

  it('reports pnpm global virtual-store refusal without revealing the manager path', () => {
    const f = fixture('pnpm', 'global', '10.14.0');
    const response = f.run({ FAIL_TEST_PNPM_STORE: '1' });
    expect(response.status).toBe(1);
    expect(response.stderr).toContain(
      'pnpm refused to reuse its global virtual store'
    );
    expect(response.stderr).not.toContain('fixture-private store path');
    expect(f.calls().filter(call => call.args[0] === 'add')).toHaveLength(1);
    expect(JSON.parse(readFileSync(f.receipt, 'utf8')).version).toBe(original);
    expect(readFileSync(f.registry, 'utf8')).toBe('keep');
  });

  it('reports manager failure without echoing private diagnostics or changing a browser receipt', () => {
    const f = fixture('npm', 'local', '11.21.3');
    const response = f.run({ FAIL_TEST_UPGRADE: '1' });
    expect(response.status).toBe(1);
    expect(response.stderr).toContain('did not verify a successful upgrade');
    expect(response.stderr).not.toContain('secret auth header');
    expect(readFileSync(f.project, 'utf8')).toBe(f.source);
    expect(readFileSync(f.registry, 'utf8')).toBe('keep');
    expect(existsSync(f.eventFile)).toBe(false);

    const optedIn = f.run({ FAIL_TEST_UPGRADE: '1', CHVM_ERROR_REPORTING: '1' });
    expect(optedIn.status).toBe(response.status);
    expect(optedIn.stdout).toBe(response.stdout);
    expect(optedIn.stderr).toBe(response.stderr);
    const envelope = readFileSync(f.eventFile, 'utf8');
    const rows = envelope.trim().split('\n');
    expect(rows).toHaveLength(3);
    expect(JSON.parse(rows[1]!).type).toBe('event');
    const payload = JSON.parse(rows[2]!);
    expect(payload.tags).toEqual({ operation: 'upgrade' });
    expect(payload.exception.values[0].value).toBe('chvm command failed');
    expect(envelope).not.toContain('secret auth header');
    expect(envelope).not.toContain('did not verify a successful upgrade');
    expect(envelope).not.toContain(JSON.stringify(f.owner).slice(1, -1));
    expect(envelope).not.toContain(f.owner.replaceAll('\\', '/'));
    expect(envelope).not.toContain('chvm@9.8.7');
    const installs = f.calls().filter(call => call.args[0] === 'install');
    expect(installs).toHaveLength(2); // One native invocation in each run, no retry.
    expect(
      installs.every(call => call.args.includes('--ignore-scripts') && call.cwd === f.owner)
    ).toBe(true);
    expect(readFileSync(f.project, 'utf8')).toBe(f.source);
    expect(readFileSync(f.registry, 'utf8')).toBe('keep');
  });
});
