import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { execFile, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import lockfile from 'proper-lockfile';
import { runBuiltCli } from '../helpers/run-built-cli.js';
import { cleanupTestDir, createTestDir } from '../helpers/test-utils.js';

const cli = fileURLToPath(new URL('../../dist/cli.cjs', import.meta.url));
const provider = 'firefox-mozilla';
const version = '140.0esr';
const archive = 'https://archive.mozilla.org/pub/firefox/releases/140.0esr/linux-x86_64/en-US/firefox-140.0esr.tar.xz';
const supported = process.platform === 'linux' && process.arch === 'x64' && process.getuid?.() !== 0;
const osRelease = supported && existsSync('/etc/os-release') ? readFileSync('/etc/os-release', 'utf8') : '';
// This extra qualification must not make Python a dependency of normal CLI tests.
const supportsNativeStaging = /^ID="?ubuntu"?$/m.test(osRelease)
  && /^VERSION_ID="?24\.04"?$/m.test(osRelease) && existsSync('/usr/bin/python3');

describe('chvm Mozilla Firefox preview (bundled CLI, offline)', () => {
  let temp: string;
  let home: string;
  let requests: string;

  beforeEach(() => {
    temp = createTestDir();
    home = join(temp, 'Firefox preview with spaces');
    requests = join(temp, 'requests.txt');
  });
  afterEach(() => cleanupTestDir(temp));

  function offlineInstall(mode: 'wrong-digest' | 'redirect') {
    const preload = join(temp, 'mozilla-fixture.cjs');
    const reply = mode === 'redirect'
      ? "return new Response(null, { status: 302, headers: { location: 'https://example.invalid/other' } });"
      : "let left = 74826668; const data = new Uint8Array(1024 * 1024); " +
        "return new Response(new ReadableStream({ pull(controller) { " +
        "if (left <= 0) { controller.close(); return; } " +
        "const n = Math.min(left, data.length); controller.enqueue(data.subarray(0, n)); left -= n;" +
        "} }));";
    writeFileSync(preload, [
      "const { appendFileSync } = require('node:fs');",
      'globalThis.fetch = async input => {',
      '  const url = new URL(input).href;',
      '  appendFileSync(' + JSON.stringify(requests) + ", url + '\\n');",
      '  if (url !== ' + JSON.stringify(archive) + ") throw new Error('Unexpected network request');",
      reply,
      '};',
    ].join('\n'));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(?:https?_proxy|all_proxy|no_proxy)$/i.test(key)
    ));
    const result = spawnSync(process.execPath, ['--require', preload, cli, 'install', version, '--provider', provider], {
      encoding: 'utf8', env: { ...env, CHVM_HOME: home, NO_COLOR: '1' }, timeout: 15_000,
    });
    if (result.error) throw result.error;
    return result;
  }

  (supported ? it : it.skip)('rejects a wrong checksum even at the exact expected size; leaves legacy state intact', () => {
    mkdirSync(home);
    const legacy = join(home, 'installed.json');
    writeFileSync(legacy, '{"legacyFixture":true}\n');
    const result = offlineInstall('wrong-digest');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('pinned size or SHA-256 verification');
    expect(readFileSync(requests, 'utf8').trim()).toBe(archive);
    expect(readFileSync(legacy, 'utf8')).toBe('{"legacyFixture":true}\n');
    expect(readdirSync(join(home, 'providers', provider, 'linux64'))).toEqual([]);
    const which = runBuiltCli(['which', version, '--provider', provider], home);
    expect(which.status).toBe(1);
    expect(which.stdout).toBe('');
  });

  (supported ? it : it.skip)('refuses redirects without attempting another download', () => {
    const result = offlineInstall('redirect');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Refusing a redirect for a pinned HTTP request');
    expect(readFileSync(requests, 'utf8').trim()).toBe(archive);
    expect(readdirSync(join(home, 'providers', provider, 'linux64'))).toEqual([]);
  });

  (supported ? it : it.skip)('rejects linked provider storage before any network activity', () => {
    mkdirSync(home);
    const elsewhere = join(temp, 'outside-provider-storage');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(home, 'providers'), 'dir');
    const result = offlineInstall('wrong-digest');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Unsafe Mozilla Firefox storage directory');
    expect(existsSync(requests)).toBe(false);
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  (supported ? it : it.skip)('rejects shared writable storage before touching the network', () => {
    mkdirSync(home);
    chmodSync(home, 0o777);
    const result = offlineInstall('wrong-digest');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Unsafe Mozilla Firefox storage directory');
    expect(existsSync(requests)).toBe(false);
    expect(readdirSync(home)).toEqual([]);
  });

  const historic = {
    version, appVersion: '140.0', buildId: '20250617121454',
    sha256: '275b6a15b61553469d18cf5ec9d3571e2e82c1e661702a83a695f13b94d80543',
  };
  const newer = {
    version: '153.8.0esr', appVersion: '153.8.0', buildId: '20261117185949',
    sha256: 'a252c83e79b5520d452c6d49917c4ab3482ba9f35f856477b6c545efc5c493ac',
  };
  const latest = {
    version: '153.9.0esr', appVersion: '153.9.0', buildId: '20261202012535',
    sha256: '59d3245692ab4522bac50a8fe06d55e5783f95fe0bae9416bc93b113d3d8bc99',
  };
  function createLocatorFixture(target = historic, receiptBuildId = target.buildId) {
    const installation = join(home, 'providers', provider, 'linux64', target.version);
    const payload = join(installation, 'firefox');
    mkdirSync(join(payload, 'browser'), { recursive: true, mode: 0o700 });

    // Deliberately incomplete ELF headers: enough for the locator's layout
    // check, not runnable browser programs.
    const inertHeader = Buffer.from([
      0x7f, 0x45, 0x4c, 0x46, 2, 1, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0x3e, 0,
    ]);
    for (const file of ['firefox', 'firefox-bin']) {
      const executable = join(payload, file);
      writeFileSync(executable, inertHeader);
      chmodSync(executable, 0o700);
    }
    for (const file of ['libxul.so', 'omni.ja', 'browser/omni.ja', 'platform.ini']) {
      writeFileSync(join(payload, file), '');
    }
    const metadataPath = join(payload, 'application.ini');
    writeFileSync(metadataPath, `[App]\nName=Firefox\nVersion=${target.appVersion}\nBuildID=${target.buildId}\n`);
    const receiptPath = join(installation, 'verified-artifact.json');
    const receiptBytes = JSON.stringify({
      schemaVersion: 1,
      provider,
      version: target.version,
      buildId: receiptBuildId,
      platform: 'linux64',
      locale: 'en-US',
      sha256: target.sha256,
    });
    writeFileSync(receiptPath, receiptBytes);
    return { executablePath: realpathSync(join(payload, 'firefox')), receiptPath, receiptBytes, metadataPath };
  }

  (supported ? it : it.skip)('blocks the bundled CLI and the read-only Firefox removal preflight on the same provider lock', async () => {
    const selected = createLocatorFixture(latest);
    chmodSync(selected.receiptPath, 0o400);
    const sibling = createLocatorFixture(newer);
    const directory = realpathSync(join(home, 'providers', provider, 'linux64'));
    const profile = join(directory, 'launch-profiles', 'inert');
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    const profileMarker = join(profile, 'marker');
    const chromium = join(home, 'installed.json');
    writeFileSync(profileMarker, 'keep profile');
    writeFileSync(chromium, '{"legacyFixture":true}\n');
    const paths = [
      selected.receiptPath, selected.executablePath, sibling.receiptPath, sibling.executablePath,
      profileMarker, chromium,
    ];
    const snapshot = () => ({
      children: readdirSync(directory).sort(),
      files: paths.map(path => {
        const { dev, ino, mode, mtimeMs } = lstatSync(path);
        return { dev, ino, mode, mtimeMs, bytes: readFileSync(path) };
      }),
    });
    const before = snapshot();
    const requestsPath = join(temp, 'unexpected-network.cjs');
    writeFileSync(requestsPath, "globalThis.fetch = async () => { throw new Error('Unexpected fetch'); };\n");
    const args = ['install', latest.version, '--provider', provider];
    const env = { ...process.env, CHVM_HOME: home, NO_COLOR: '1', CHVM_ERROR_REPORTING: '0' };
    // Child entry point exists only in this test. Acquire the real provider
    // resource before the experimental planner can observe any fixture file.
    const preflightSource = String.raw`import lockfile from 'proper-lockfile';
      import { closeSync, constants, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
      import { join } from 'node:path';
      const [home, plannerUrl] = process.argv.slice(1);
      const { planFirefoxRemovalFixture } = await import(plannerUrl);
      let observed = 0;
      let release;
      try {
        release = await lockfile.lock(join(home, 'providers', 'firefox-mozilla', 'linux64'), { retries: 0 });
      } catch (error) {
        if (error.code !== 'ELOCKED') throw error;
        console.log(JSON.stringify({ status: error.code, observed }));
      }
      if (release) {
        try {
          const plan = planFirefoxRemovalFixture({
            platform: process.platform, arch: process.arch, uid: process.getuid(),
            provider: 'firefox-mozilla', selector: '153.9.0esr',
          }, relative => {
            observed += 1;
            const fd = openSync(join(home, relative), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
            try {
              const info = fstatSync(fd);
              const mount = Number(/^mnt_id:\s+(\d+)$/m.exec(readFileSync('/proc/self/fdinfo/' + fd, 'utf8'))?.[1]);
              const kind = info.isDirectory() ? 'directory' : info.isFile() ? 'file' : 'unknown';
              const identity = {
                kind, uid: info.uid, device: info.dev, inode: info.ino, mount,
                changeToken: Math.floor(info.ctimeMs), mode: info.mode & 0o777, links: info.nlink,
              };
              if (kind !== 'file') return identity;
              const bytes = Buffer.alloc(513);
              const size = readSync(fd, bytes, 0, bytes.length, 0);
              if (size === bytes.length) throw new Error('Oversized inert receipt');
              return { ...identity, bytes: bytes.toString('utf8', 0, size) };
            } finally {
              closeSync(fd);
            }
          });
          console.log(JSON.stringify({ status: 'planned', observed, plan }));
        } finally {
          await release();
        }
      }`;
    const planner = new URL('../../scripts/research/firefox-uninstall-plan/firefox-1539-removal-plan.mjs', import.meta.url);
    const preflight = async () => {
      const { stdout } = await promisify(execFile)(process.execPath, [
        '--input-type=module', '--eval', preflightSource, '--', home, planner.href,
      ], { cwd: fileURLToPath(new URL('../../', import.meta.url)), env, encoding: 'utf8', timeout: 5_000 });
      return JSON.parse(stdout);
    };
    const lockPath = directory + '.lock';
    const release = await lockfile.lock(directory);
    try {
      const lockIdentity = lstatSync(lockPath);
      await expect(preflight()).resolves.toEqual({ status: 'ELOCKED', observed: 0 });
      expect(lstatSync(lockPath).ino).toBe(lockIdentity.ino);
      expect(snapshot()).toEqual(before);
      // Asynchronous so the lock owner can keep its real heartbeat while the
      // unmodified CLI uses its normal, bounded retry policy.
      const blocked = await new Promise<{ code: number | string; stderr: string; stdout: string }>(resolve => {
        execFile(process.execPath, ['--require', requestsPath, cli, ...args], {
          env, encoding: 'utf8', timeout: 35_000,
        }, (error, stdout, stderr) => resolve({ code: error ? error.code ?? 'terminated' : 0, stdout, stderr }));
      });
      expect(blocked.code).toBe(1);
      expect(blocked.stderr).toContain('Lock file is already being held');
      expect(blocked.stdout).not.toContain('Installed Mozilla Firefox');
      expect(snapshot()).toEqual(before);
    } finally {
      await release();
    }
    await expect(preflight()).resolves.toEqual({
      status: 'planned', observed: 14, plan: {
        kind: 'read-only-synthetic-plan', selector: latest.version,
        lockResource: 'providers/firefox-mozilla/linux64',
        target: 'providers/firefox-mozilla/linux64/' + latest.version,
        receipt: 'providers/firefox-mozilla/linux64/' + latest.version + '/verified-artifact.json',
      },
    });
    expect(existsSync(lockPath)).toBe(false);
    expect(snapshot()).toEqual(before);
    const available = spawnSync(process.execPath, ['--require', requestsPath, cli, ...args], {
      env, encoding: 'utf8', timeout: 10_000,
    });
    if (available.error) throw available.error;
    expect(available.status).toBe(0);
    expect(available.stdout).toContain('Installed Mozilla Firefox ' + latest.version);
    expect(snapshot()).toEqual(before);
  }, 50_000);

  (supportsNativeStaging ? it : it.skip)('validates staged inventory in a fresh reader behind the Firefox provider lock', async () => {
    const native = fileURLToPath(new URL('../../scripts/research/firefox-held-receipt/staging-reopen-native.py', import.meta.url));
    const run = promisify(execFile);
    const env = { ...process.env, RUNNER_TEMP: temp };
    const seeded = await run('/usr/bin/python3', ['-I', native, '--seed-only'], { timeout: 5_000, env, encoding: 'utf8' });
    expect(seeded.stderr).toBe('');
    const root = seeded.stdout.trim();
    expect(root.startsWith(join(temp, 'chvm-firefox-inert-'))).toBe(true);
    const directory = realpathSync(join(root, 'providers', provider, 'linux64'));
    const childSource = String.raw`import lockfile from 'proper-lockfile';
      import { execFile } from 'node:child_process';
      import { promisify } from 'node:util';
      import { join } from 'node:path';
      const [root, native, mode, ...witness] = process.argv.slice(1);
      const resource = join(root, 'providers', 'firefox-mozilla', 'linux64');
      process.umask(0o077); // The cooperative lock directory is private to this fixture user.
      let release;
      try {
        // The installer retries this resource; the fixture checks its immediate contention result.
        release = await lockfile.lock(resource, { retries: 0 });
      } catch (error) {
        if (error.code !== 'ELOCKED') throw error;
        console.log(JSON.stringify({ status: error.code, readerDispatched: false }));
      }
      if (release) {
        try {
          if (!(await lockfile.check(resource))) throw new Error('Provider lock missing before staged read');
          const { stdout, stderr } = await promisify(execFile)('/usr/bin/python3', [
            '-I', native, root, mode, ...witness,
          ], { encoding: 'utf8', timeout: 5_000 });
          if (stderr || !(await lockfile.check(resource))) throw new Error('Locked staged read did not finish cleanly');
          console.log(JSON.stringify({ status: 'verified', readerDispatched: true, report: stdout.trim() }));
        } finally {
          await release();
        }
      }`;
    const lockedProcess = async (fixture: string, action: string, witness: string[] = []) => {
      const { stdout } = await run(process.execPath, [
        '--input-type=module', '--eval', childSource, '--', fixture, native, action, ...witness,
      ], { cwd: fileURLToPath(new URL('../../', import.meta.url)), env, encoding: 'utf8', timeout: 10_000 });
      return JSON.parse(stdout);
    };
    const reader = () => lockedProcess(root, '--locked-inventory');
    const lockPath = directory + '.lock';
    const release = await lockfile.lock(directory);
    try {
      const before = lstatSync(lockPath);
      await expect(reader()).resolves.toEqual({ status: 'ELOCKED', readerDispatched: false });
      expect(lstatSync(lockPath).ino).toBe(before.ino);
    } finally {
      await release();
    }
    await expect(reader()).resolves.toEqual({
      status: 'verified',
      readerDispatched: true,
      report: 'Locked inventory reader matched the reviewed receipt in both held wrappers, refused extra, missing and same-size hash drift, and preserved the fresh pin.',
    });
    console.log('Locked read compared the reviewed receipt in both held wrappers.');
    expect(existsSync(lockPath)).toBe(false);

    // This distinct writer exits normally with the exact empty staged member
    // still present. Neither worker receives a filesystem target name.
    const exact = await run('/usr/bin/python3', ['-I', native, '--seed-exact-boundary'], {
      timeout: 5_000, env, encoding: 'utf8',
    });
    expect(exact.stderr).toBe('');
    const witness = JSON.parse(exact.stdout);
    expect(witness.root.startsWith(join(temp, 'chvm-firefox-exact-'))).toBe(true);
    expect(witness.nonce).toMatch(/^[0-9a-f]{32}$/);
    const exactDirectory = realpathSync(join(witness.root, 'providers', provider, 'linux64'));
    const remove = () => lockedProcess(witness.root, '--locked-exact-remove', [witness.nonce]);
    const exactRelease = await lockfile.lock(exactDirectory);
    try {
      await expect(remove()).resolves.toEqual({ status: 'ELOCKED', readerDispatched: false });
    } finally {
      await exactRelease();
    }
    await expect(remove()).resolves.toEqual({
      status: 'verified', readerDispatched: true,
      report: 'Exact staged zero-byte member unlinked after seven refusals; fresh pin and receipts preserved.',
    });
    await expect(lockedProcess(witness.root, '--locked-exact-reopen', [witness.nonce])).resolves.toEqual({
      status: 'verified', readerDispatched: true,
      report: 'Fresh locked reopen verified only the staged zero-byte member is gone.',
    });
    expect(existsSync(exactDirectory + '.lock')).toBe(false);
    console.log('Locked exact fixture unlinked one staged zero-byte file; fresh-process reopen preserved the replacement.');
  }, 45_000);

  (supported ? it : it.skip)('locates a pinned Firefox install as a path or schema-versioned JSON', () => {
    const { executablePath, receiptPath, receiptBytes } = createLocatorFixture();
    const args = ['which', version, '--provider', provider];
    const plain = runBuiltCli(args, home);
    expect(plain.status).toBe(0);
    expect(plain.stdout.trim()).toBe(executablePath);

    const json = runBuiltCli([...args, '--json'], home);
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual({
      schemaVersion: 1,
      provider,
      versionLabel: version,
      buildId: '20250617121454',
      executablePath,
    });
    expect(readFileSync(receiptPath, 'utf8')).toBe(receiptBytes);
  });

  (supported ? it : it.skip)('does not return an executable for a receipt with the wrong build ID', () => {
    const { receiptPath, receiptBytes } = createLocatorFixture(historic, '20250617121455');
    const result = runBuiltCli(['which', version, '--provider', provider, '--json'], home);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('installation receipt does not match the pinned artifact');
    expect(readFileSync(receiptPath, 'utf8')).toBe(receiptBytes);
  });

  (supported ? it : it.skip)('locates each pinned version side by side without substituting a receipt', () => {
    const old = createLocatorFixture(historic);
    const previous = createLocatorFixture(newer);
    const added = createLocatorFixture(latest);
    const earlier = [[historic, old], [newer, previous]] as const;
    for (const [target, fixture] of [...earlier, [latest, added]] as const) {
      const result = runBuiltCli(['which', target.version, '--provider', provider, '--json'], home);
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        schemaVersion: 1, provider, versionLabel: target.version, buildId: target.buildId,
        executablePath: fixture.executablePath,
      });
      expect(readFileSync(fixture.receiptPath, 'utf8')).toBe(fixture.receiptBytes);
    }
    writeFileSync(added.receiptPath, previous.receiptBytes);
    const result = runBuiltCli(['which', latest.version, '--provider', provider], home);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('installation receipt does not match the pinned artifact');
    expect(readFileSync(added.receiptPath, 'utf8')).toBe(previous.receiptBytes);
    for (const [target, fixture] of earlier) {
      const unchanged = runBuiltCli(['which', target.version, '--provider', provider], home);
      expect(unchanged.status).toBe(0);
      expect(unchanged.stdout.trim()).toBe(fixture.executablePath);
      expect(readFileSync(fixture.receiptPath, 'utf8')).toBe(fixture.receiptBytes);
    }
  });

  (supported ? it : it.skip).each([
    ['values outside App', '[Other]\nName=Firefox\nVersion=153.8.0\nBuildID=20261117185949\n'],
    ['conflicting build IDs', '[App]\nName=Firefox\nVersion=153.8.0\nBuildID=20261117185949\nBuildID=0\n'],
    ['duplicate App sections', '[App]\nName=Firefox\nVersion=153.8.0\nBuildID=20261117185949\n[App]\nOther=1\n'],
  ])('refuses ambiguous application metadata (%s) without modifying it', (_case, metadata) => {
    const fixture = createLocatorFixture(newer);
    writeFileSync(fixture.metadataPath, metadata);
    for (const command of ['which', 'install']) {
      const result = runBuiltCli([command, newer.version, '--provider', provider], home);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('does not match the pinned application build');
    }
    expect(readFileSync(fixture.metadataPath, 'utf8')).toBe(metadata);
    expect(readFileSync(fixture.receiptPath, 'utf8')).toBe(fixture.receiptBytes);
  });

  function runFirefoxOpen(selector: string, flags: string[] = [], asRoot = false) {
    const preload = join(temp, 'firefox-open-deny-network.cjs');
    const marker = join(temp, 'unexpected-browser-dispatch');
    writeFileSync(preload, [
      "const fs = require('node:fs');",
      "const child = require('node:child_process');",
      "const { syncBuiltinESMExports } = require('node:module');",
      "globalThis.fetch = async () => { fs.appendFileSync(" + JSON.stringify(requests) + ", 'unexpected'); throw Error('unexpected network'); };",
      "child.spawn = () => { fs.appendFileSync(" + JSON.stringify(marker) + ", 'unexpected'); throw Error('unexpected spawn'); };",
      asRoot ? 'process.getuid = () => 0;' : '',
      'syncBuiltinESMExports();',
    ].join('\n'));
    const out = spawnSync(process.execPath, ['--require', preload, cli, 'open', selector, '--provider', provider, ...flags], {
      encoding: 'utf8', timeout: 10_000,
      env: { ...process.env, CHVM_HOME: home, NO_COLOR: '1', DISPLAY: ':999', CHVM_DISABLE_UPDATE_CHECK: '1' },
    });
    if (out.error) throw out.error;
    expect(out.status).toBe(1);
    expect(out.stdout).toBe('');
    expect(existsSync(requests)).toBe(false);
    expect(existsSync(marker)).toBe(false);
    return out.stderr;
  }

  it('refuses Firefox launch with Chromium-only options before accessing storage', () => {
    expect(runFirefoxOpen(latest.version, ['--disable-cors'])).toContain('--disable-cors is only available for Chromium.');
    expect(existsSync(home)).toBe(false);
  });

  it('rejects a moving Firefox launch selector or unsupported host without touching storage', () => {
    expect(runFirefoxOpen('latest')).toMatch(/requires exact version 153\.9\.0esr|only supports Linux x64|as a non-root user/);
    expect(existsSync(home)).toBe(false);
  });

  (supported ? it : it.skip)('does not spawn or install Firefox for a missing exact pin or root', () => {
    expect(runFirefoxOpen(latest.version)).toContain('Mozilla Firefox is not installed');
    expect(runFirefoxOpen(latest.version, [], true)).toContain('as a non-root user');
    expect(existsSync(home)).toBe(false);
  });

  (supported ? it : it.skip)('does not execute a locator-accepted Firefox fixture with different file bytes', () => {
    const f = createLocatorFixture(latest);
    const profileStore = join(home, 'providers', provider, 'linux64', 'launch-profiles');
    mkdirSync(profileStore, { mode: 0o700 });
    const oldProfile = join(profileStore, 'old-fixture-profile');
    mkdirSync(oldProfile, { mode: 0o700 });
    const oldData = join(oldProfile, 'marker');
    writeFileSync(oldData, 'leave intact');
    expect(runBuiltCli(['which', latest.version, '--provider', provider], home).status).toBe(0);
    const before = readFileSync(f.executablePath);
    expect(runFirefoxOpen(latest.version)).toContain('Install the same exact version in a new private CHVM_HOME.');
    expect(readFileSync(f.executablePath)).toEqual(before);
    expect(readFileSync(f.receiptPath, 'utf8')).toBe(f.receiptBytes);
    expect(readFileSync(oldData, 'utf8')).toBe('leave intact');
    expect(readdirSync(profileStore)).toEqual(['old-fixture-profile']);
  });

  it('never resolves latest or touches storage for a non-exact selector', () => {
    const result = runBuiltCli(['install', 'latest', '--provider', provider], home);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/exact version 140\.0esr|only supports Linux x64/);
    expect(existsSync(home)).toBe(false);
  });
});
