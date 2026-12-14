import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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


  it('does not let an alternate M80 receipt or catalog row affect ordinary selectors', () => {
    const alt = '80.0.3971.0';
    const primary = '80.0.3987.0';
    const alternatePath = join(home, 'installs', alt + '.app');
    const primaryPath = join(home, 'installs', primary + '.app');
    const receipt = join(home, 'installed.json');
    const preload = join(home, 'offline-m80-alternate.cjs');
    writeFileSync(preload, [
      "Object.defineProperty(process, 'platform', { value: 'darwin' });",
      "Object.defineProperty(process, 'arch', { value: 'arm64' });",
      "require('node:child_process').execFile = require('node:child_process').spawn = () => { throw new Error('unexpected process launch'); };",
      "global.fetch = async () => { throw new Error('unexpected network'); };",
    ].join('\n'));
    const cli = fileURLToPath(new URL('../../dist/cli.cjs', import.meta.url));
    const call = (command: string, selector: string) => spawnSync(process.execPath, ['--require', preload, cli, command, selector], {
      encoding: 'utf8', timeout: 10_000,
      env: { ...process.env, CI: 'true', CHVM_HOME: home, CHVM_TELEMETRY: 'off', CHVM_APPLE_SILICON_PREVIEW: '0' },
    });
    const original = JSON.stringify({ [alt]: { path: alternatePath, revision: '716094' } });
    writeFileSync(receipt, original);
    const catalog = join(home, 'available.json');
    writeFileSync(catalog, JSON.stringify([
      { version: alt, chromium_main_branch_position: 716094 },
      { version: primary, chromium_main_branch_position: null },
    ]));
    for (const query of ['80', 'latest', 'oldest']) {
      const ordinary = call('open', query);
      expect(ordinary.status).toBe(1);
      expect(ordinary.stderr).toContain('No Chromium snapshot revision is available for ' + primary);
      expect(ordinary.stdout).not.toMatch(/Installing|Opening Chromium/);
    }
    for (const command of ['open', 'which']) {
      for (const query of [alt, '716094']) {
        const refused = call(command, query);
        expect(refused.status).toBe(1);
        expect(refused.stderr).toContain('requires its exact version 80.0.3971.0 and explicit Early Access');
        expect(refused.stdout).not.toMatch(/Installing|Opening Chromium/);
      }
    }
    expect(readFileSync(receipt, 'utf8')).toBe(original);

    // No executable exists. Only the genuine ordinary receipt gets as far
    // as executable lookup; the alternate is still present and unchanged.
    mkdirSync(primaryPath, { recursive: true });
    writeFileSync(receipt, JSON.stringify({
      [alt]: { path: alternatePath, revision: '716094' },
      [primary]: { path: primaryPath, revision: '722274' },
    }));
    writeFileSync(catalog, JSON.stringify([
      { version: alt, chromium_main_branch_position: 716094 },
      { version: primary, chromium_main_branch_position: 722274 },
    ]));
    const ordinary = call('open', '80');
    expect(ordinary.status).toBe(1);
    expect(ordinary.stderr).toContain('The installed Chromium executable is missing.');
    expect(ordinary.stdout).not.toMatch(/Installing|Opening Chromium/);
    expect(existsSync(join(home, 'profiles'))).toBe(false);
  });

  const version = '92.0.4515.159';
  const oldRevision = 885287;
  const newRevision = 885288;

  function writeRegistry() {
    const path = join(home, 'installs', process.platform === 'darwin' ? version + '.app' : version);
    const file = join(home, 'installed.json');
    writeFileSync(file, JSON.stringify({ [version]: { path, revision: String(oldRevision) } }));
    return file;
  }

  it.each(['missing', 'malformed'])('checks an installed exact revision with a %s catalog without launching', (state) => {
    writeRegistry();
    const cache = join(home, 'available.json');
    if (state === 'missing') rmSync(cache);
    else writeFileSync(cache, 'null');
    const result = runBuiltCli(['open', String(oldRevision)], home);
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain('Opening Chromium');
    expect(result.stdout).not.toContain('Installing');
    expect(existsSync(join(home, 'profiles', version))).toBe(false);
    expect(result.stderr).toMatch(/installs directory is missing|directory is missing|support only macOS/);
  });

  it('does not choose a launch or profile from an ambiguous registry', () => {
    // This inert fixture contains no executable or install files.
    const raw = '{"' + version + '":{"revision":"885287","path":"local","Revision":"885288"}}';
    writeFileSync(join(home, 'installed.json'), raw);
    const result = runBuiltCli(['open', version], home);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Ambiguous installed Chromium registry identity');
    expect(result.stdout).not.toContain('Opening Chromium');
    expect(existsSync(join(home, 'profiles', version))).toBe(false);
    expect(readFileSync(join(home, 'installed.json'), 'utf8')).toBe(raw);
  });

  it('refuses a changed revision under the already selected label', () => {
    const file = writeRegistry();
    const initial = readFileSync(file, 'utf8');
    const changed = JSON.stringify({
      [version]: { path: join(home, 'installs', version), revision: String(newRevision) },
    });
    const preload = join(home, 'change-second-receipt-read.cjs');
    const readTrace = join(home, 'registry-read-count.txt');
    writeFileSync(preload, [
      "const fs = require('node:fs/promises');",
      "const local = require('node:fs');",
      "const child = require('node:child_process');",
      "const previous = fs.open; let reads = 0;",
      "fs.open = async (filename, ...args) => {",
      "  const descriptor = await previous(filename, ...args);",
      "  if (filename !== " + JSON.stringify(file) + ") return descriptor;",
      "  const close = descriptor.close.bind(descriptor);",
      "  descriptor.close = async () => {",
      "    await close();",
      "    const read = ++reads;",
      "    if (read === 1) local.writeFileSync(filename, " + JSON.stringify(changed) + ");",
      "    if (read === 2) local.writeFileSync(filename, " + JSON.stringify(initial) + ");",
      "    local.appendFileSync(" + JSON.stringify(readTrace) + ", String(read));",
      "  };",
      "  return descriptor;",
      "};",
      "child.execFile = child.spawn = () => { throw new Error('unexpected launch'); };",
    ].join('\n'));
    const cli = fileURLToPath(new URL('../../dist/cli.cjs', import.meta.url));
    const result = spawnSync(process.execPath, ['--require', preload, cli, 'open', version], {
      encoding: 'utf8',
      env: { ...process.env, CHVM_HOME: home, NO_COLOR: '1' },
      timeout: 10_000,
    });
    if (result.error) throw result.error;
    expect(result.status).toBe(1);
    // Unsupported hosts refuse first, independently of the receipt identity.
    const supported = process.platform === 'darwin' && process.arch === 'arm64' ||
      process.platform === 'win32' && process.arch === 'x64';
    expect(result.stderr).toContain(supported
      ? 'selected Chromium installation changed before launch'
      : 'support only macOS Apple Silicon and Windows x64');
    expect(result.stdout).not.toContain('Opening Chromium');
    expect(existsSync(join(home, 'profiles', version))).toBe(false);
    expect(readFileSync(readTrace, 'utf8')).toBe('12');
    expect(readFileSync(file, 'utf8')).toBe(initial);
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
    const change = JSON.stringify([
      { version: oldRevision + '.0.0.1', chromium_main_branch_position: newRevision, channel: 'Stable' },
    ]);
    const observations = join(home, 'catalog-reads.txt');
    // Change only the temporary test catalog, after its first descriptor is closed.
    writeFileSync(preload, [
      "const fs = require('node:fs/promises');",
      "const previous = fs.open; let reads = 0;",
      "fs.open = async (file, ...args) => {",
      "  const handle = await previous(file, ...args);",
      "  if (file !== " + JSON.stringify(join(home, 'available.json')) + ") return handle;",
      "  const close = handle.close.bind(handle);",
      "  handle.close = async () => {",
      "    await close();",
      "    await fs.appendFile(" + JSON.stringify(observations) + ", String(++reads));",
      "    if (reads === 1) await fs.writeFile(file, " + JSON.stringify(change) + ");",
      "  };",
      "  return handle;",
      "};",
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
    expect(readFileSync(observations, 'utf8')).toBe('12');
    expect(result.stdout).not.toContain('Opening Chromium');
    expect(existsSync(join(home, 'installed.json'))).toBe(false);
  });

  const macArm = process.platform === 'darwin' && process.arch === 'arm64';
  const winX64 = process.platform === 'win32' && process.arch === 'x64';

  (macArm || winX64 ? it : it.skip)('passes literal native arguments and propagates a launch error', () => {
    const spacedHome = join(home, 'home with spaces');
    const app = join(spacedHome, 'installs', macArm ? version + '.app' : version);
    const executable = macArm ? join(app, 'Contents', 'MacOS', 'Chromium') : join(app, 'chrome.exe');
    mkdirSync(dirname(executable), { recursive: true });
    // The executable is a fixture; the GUI subprocess is never run.
    writeFileSync(executable, 'not a browser', { mode: 0o755 });
    const info = join(app, 'Contents', 'Info.plist');
    const writeBundleEntry = (entry: string) => writeFileSync(info,
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<plist version="1.0"><dict><key>CFBundleExecutable</key><string>' +
      entry + '</string></dict></plist>');
    const installed = join(spacedHome, 'installed.json');
    const writeReceipt = (path: string) => writeFileSync(installed,
      JSON.stringify({ [version]: { path, revision: String(oldRevision) } }));

    const preload = join(home, 'capture-launch.cjs');
    const capturedPath = join(home, 'launch.json');
    writeFileSync(preload, [
      "const child = require('node:child_process');",
      "const execFile = child.execFile;",
      "const fs = require('node:fs');",
      "const { EventEmitter } = require('node:events');",
      "const record = (kind, file, args, options) => fs.writeFileSync(process.env.CHVM_TEST_LAUNCH_JSON,",
      "  JSON.stringify({ kind, file, args, options }));",
      "const failure = process.env.CHVM_TEST_LAUNCH_FAIL === '1' ? new Error('controlled launch failure') : null;",
      "child.execFile = (file, args, options, callback) => {",
      "  if (file === '/usr/libexec/PlistBuddy') return execFile(file, args, options, callback);",
      "  record('execFile', file, args, options); queueMicrotask(() => callback(failure));",
      "};",
      "child.spawn = (file, args, options) => {",
      "  record('spawn', file, args, options); const result = new EventEmitter();",
      "  result.unref = () => {}; queueMicrotask(() => failure ? result.emit('error', failure) : result.emit('spawn')); return result;",
      "};",
      "child.exec = () => { throw new Error('must not start a shell'); };",
    ].join('\n'));
    const cli = fileURLToPath(new URL('../../dist/cli.cjs', import.meta.url));
    const runLaunch = (fail = false) => spawnSync(process.execPath, ['--require', preload, cli, 'open', String(oldRevision)], {
      encoding: 'utf8',
      env: {
        ...process.env, CHVM_HOME: spacedHome, CHVM_TEST_LAUNCH_JSON: capturedPath,
        CHVM_TEST_LAUNCH_FAIL: fail ? '1' : '0', NO_COLOR: '1',
      },
      timeout: 10_000,
    });
    // Reject a selected receipt that names a different inert managed sibling.
    const sibling = join(spacedHome, 'installs', macArm ? '92.0.4515.160.app' : '92.0.4515.160');
    mkdirSync(sibling);
    writeReceipt(sibling);
    const mismatched = runLaunch();
    if (mismatched.error) throw mismatched.error;
    expect(mismatched.status).toBe(1);
    expect(mismatched.stderr).toContain('does not match its selected label');
    expect(existsSync(capturedPath)).toBe(false);
    expect(existsSync(join(spacedHome, 'profiles'))).toBe(false);
    writeReceipt(app);

    if (macArm) {
      writeBundleEntry('Fixture');
      const rejected = runLaunch();
      if (rejected.error) throw rejected.error;
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain('does not name its managed Chromium executable');
      expect(existsSync(capturedPath)).toBe(false);
      expect(existsSync(join(spacedHome, 'profiles', version))).toBe(false);
      writeBundleEntry('Chromium');
    }

    // A redirected profiles root must not be used or get a new profile.
    const otherProfiles = join(spacedHome, 'inert profiles');
    const profiles = join(spacedHome, 'profiles');
    mkdirSync(otherProfiles);
    symlinkSync(otherProfiles, profiles, macArm ? 'dir' : 'junction');
    const redirected = runLaunch();
    if (redirected.error) throw redirected.error;
    expect(redirected.status).toBe(1);
    expect(redirected.stderr).toContain('profile directory is redirected');
    expect(existsSync(capturedPath)).toBe(false);
    expect(existsSync(join(otherProfiles, version))).toBe(false);
    rmSync(profiles);

    mkdirSync(profiles);
    const linkedProfile = join(profiles, version);
    symlinkSync(otherProfiles, linkedProfile, macArm ? 'dir' : 'junction');
    const redirectedProfile = runLaunch();
    if (redirectedProfile.error) throw redirectedProfile.error;
    expect(redirectedProfile.status).toBe(1);
    expect(redirectedProfile.stderr).toContain('profile directory is redirected');
    expect(existsSync(capturedPath)).toBe(false);
    rmSync(linkedProfile);

    const result = runLaunch();
    if (result.error) throw result.error;
    const profile = '--user-data-dir=' + join(realpathSync.native(spacedHome), 'profiles', version);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    const launch = JSON.parse(readFileSync(capturedPath, 'utf8'));
    expect(launch).toEqual(macArm ? {
      kind: 'execFile',
      file: '/usr/bin/open',
      args: ['-n', '-a', realpathSync.native(app), '--args', profile],
      options: { shell: false },
    } : {
      kind: 'spawn',
      file: realpathSync.native(executable),
      args: [profile],
      options: { detached: true, shell: false, stdio: 'ignore' },
    });

    const failure = runLaunch(true);
    if (failure.error) throw failure.error;
    expect(failure.status).toBe(1);
    expect(failure.stderr).toContain('Error: controlled launch failure');
    expect(failure.stderr.match(/Error:/g)).toHaveLength(1);
  });

  (macArm ? it : it.skip)('bounds historical Apple Silicon dispatch without inferring a browser outcome', () => {
    const previewVersion = '50.0.2661.0';
    const previewHome = join(home, 'historical inert home');
    const app = join(previewHome, 'installs', previewVersion + '.app');
    const fixtures = [
      [previewVersion, '378085'],
      ['70.0.3538.0', '587811'],
      ['80.0.3987.0', '722274'],
    ];
    const entries = fixtures.map(([pin, revision]) => {
      const bundle = join(previewHome, 'installs', pin + '.app');
      const executable = join(bundle, 'Contents', 'MacOS', 'Chromium');
      mkdirSync(dirname(executable), { recursive: true });
      writeFileSync(executable, 'fixture, not a browser', { mode: 0o755 });
      writeFileSync(join(bundle, 'Contents', 'Info.plist'),
        '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>' +
        '<key>CFBundleExecutable</key><string>Chromium</string></dict></plist>');
      return [pin, { path: bundle, revision }];
    });
    writeFileSync(join(previewHome, 'installed.json'), JSON.stringify(Object.fromEntries(entries)));
    writeFileSync(join(previewHome, 'available.json'), '[]');

    const preload = join(home, 'historical-inert-dispatch.cjs');
    const trace = join(home, 'historical-dispatch.jsonl');
    const marker = 'PRIVATE_FIXTURE_STDERR';
    writeFileSync(preload, [
      "const fs = require('node:fs');",
      "const child = require('node:child_process');",
      "const nativeExecFile = child.execFile;",
      "child.execFile = (file, args, options, callback) => {",
      "  if (file === '/usr/libexec/PlistBuddy') return nativeExecFile(file, args, options, callback);",
      "  if (file === '/usr/bin/arch') { queueMicrotask(() => callback(null, '1\\n')); return; }",
      "  if (file !== '/usr/bin/open') throw new Error('unexpected executable');",
      "  fs.appendFileSync(process.env.CHVM_TEST_LAUNCH_TRACE, JSON.stringify({ file, args, options }) + '\\n');",
      "  const fixture = process.env.CHVM_TEST_LAUNCH_FIXTURE;",
      "  if (fixture === 'rejected') {",
      "    return nativeExecFile(process.execPath, ['-e', 'process.stderr.write(\"PRIVATE_FIXTURE_STDERR\"); process.exit(7)'], options, callback);",
      "  }",
      "  if (fixture === 'over-output') {",
      "    return nativeExecFile(process.execPath, ['-e', 'process.stderr.write(\"PRIVATE_FIXTURE_STDERR\".repeat(1000))'], options, callback);",
      "  }",
      "  if (fixture === 'timeout') {",
      "    return nativeExecFile(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { ...options, timeout: 60 }, callback);",
      "  }",
      "  if (fixture !== 'accepted') throw new Error('unexpected fixture');",
      "  return nativeExecFile(process.execPath, ['-e', ''], options, callback);",
      "};",
      "const custom = require('node:util').promisify.custom;",
      "child.execFile[custom] = (...args) => new Promise((resolve, reject) => {",
      "  child.execFile(...args, (error, stdout, stderr) => error ? reject(error) : resolve({ stdout, stderr }));",
      "});",
      "child.spawn = child.exec = () => { throw new Error('unexpected launch or shell'); };",
      "globalThis.fetch = () => { throw new Error('unexpected network'); };",
    ].join('\n'));

    const cli = fileURLToPath(new URL('../../dist/cli.cjs', import.meta.url));
    const run = (fixture: string, extra: string[] = [], selector = '50') => {
      rmSync(trace, { force: true });
      const result = spawnSync(process.execPath, ['--require', preload, cli, 'open', selector, ...extra], {
        encoding: 'utf8',
        env: {
          ...process.env,
          CHVM_HOME: previewHome,
          CHVM_APPLE_SILICON_PREVIEW: '1',
          CHVM_ERROR_REPORTING: '0',
          CHVM_TEST_LAUNCH_FIXTURE: fixture,
          CHVM_TEST_LAUNCH_TRACE: trace,
          NO_COLOR: '1',
        },
        timeout: 8_000,
      });
      if (result.error) throw result.error;
      return result;
    };

    const accepted = run('accepted');
    expect(accepted.status).toBe(0);
    expect(accepted.stdout).toContain('Opening Chromium 50.0.2661.0...');
    expect(accepted.stdout).toContain('macOS accepted the launch request. Chromium startup is not verified.');
    const general = 'Historical Chromium preview: use trusted local test pages, not everyday browsing.';
    expect(accepted.stderr.trim().split('\n')).toEqual([
      general, 'Known Apple Silicon issue: this Chromium build showed a blank window on a tested M1 (chvm issue #353).',
    ]);
    const launched = readFileSync(trace, 'utf8').trim().split('\n').map(row => JSON.parse(row));
    expect(launched).toEqual([{
      file: '/usr/bin/open',
      args: ['-n', '-a', realpathSync.native(app), '--args', expect.any(String), 'about:blank'],
      options: { shell: false, timeout: 10_000, killSignal: 'SIGKILL', maxBuffer: 4096 },
    }]);
    expect(launched[0].args[4]).toContain('--user-data-dir=' + join(realpathSync.native(previewHome), 'profiles', 'preview-'));

    const at80 = run('accepted', [], '80');
    expect(at80.status).toBe(0);
    expect(at80.stderr.trim().split('\n')).toEqual([
      general, 'Known Apple Silicon issue: this Chromium build closed before showing its toolbar on a tested M1 (chvm issue #353).',
    ]);
    const at80Launch = readFileSync(trace, 'utf8').trim().split('\n').map(row => JSON.parse(row));
    expect(at80Launch).toEqual([{
      file: '/usr/bin/open',
      args: ['-n', '-a', realpathSync.native(join(previewHome, 'installs', '80.0.3987.0.app')),
        '--args', expect.any(String), 'about:blank'],
      options: { shell: false, timeout: 10_000, killSignal: 'SIGKILL', maxBuffer: 4096 },
    }]);
    expect(at80Launch[0].args[4]).toContain('--user-data-dir=' + join(realpathSync.native(previewHome), 'profiles', 'preview-'));
    const at70 = run('accepted', [], '70');
    expect(at70.status).toBe(0);
    expect(at70.stderr.trim()).toBe(general);

    for (const fixture of ['rejected', 'over-output', 'timeout']) {
      const failed = run(fixture);
      const message = fixture === 'timeout'
        ? 'macOS did not confirm the launch request within 10 seconds. Chromium may still open.'
        : 'macOS did not confirm the launch request. Chromium startup is unknown.';
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain('Error: ' + message);
      expect(failed.stderr.match(/Error:/g)).toHaveLength(1);
      expect(failed.stdout).not.toContain('macOS accepted');
      expect(failed.stderr).not.toContain(marker);
      expect(failed.stderr).not.toContain(previewHome);
      expect(failed.stderr).not.toContain('--user-data-dir');
      expect(readFileSync(trace, 'utf8').trim().split('\n')).toHaveLength(1);
    }

    const refused = run('accepted', ['--disable-cors']);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('Preview Chromium must retain normal browser security.');
    expect(existsSync(trace)).toBe(false);
  });
});
