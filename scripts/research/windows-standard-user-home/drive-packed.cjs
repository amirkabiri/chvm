'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { readFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { dirname, join, relative } = require('node:path');

const label = '42.0.0.0';
const ordinaryRev = '900000002';
const previewRev = '900000001';
const inert = 'synthetic-file-not-an-executable';
let phase = 10;

async function main() {
  const [cli, sealedSha, version, ordinary, preview] = process.argv.slice(2);
  assert.equal(process.argv.length, 7);
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  assert.equal(createHash('sha256').update(await fs.readFile(cli)).digest('hex'), sealedSha);
  assert.equal(relative(ordinary, await fs.realpath(ordinary)), '');
  assert.equal(relative(preview, await fs.realpath(preview)), '');
  assert.equal(relative(dirname(ordinary), dirname(preview)), '');
  assert.notEqual(relative(ordinary, preview), '');
  assert.match(ordinary, /\\chvm-profile-fixture-[a-f0-9]{32}-ordinary$/);
  assert.match(preview, /\\chvm-profile-fixture-[a-f0-9]{32}-preview$/);
  assert.deepEqual(await fs.readdir(ordinary), []);
  assert.deepEqual(await fs.readdir(preview), []);

  const fixture = dirname(cli);
  const preload = join(fixture, 'offline-preload.cjs');
  const zip = join(fixture, 'inert.zip');
  const trace = join(preview, 'transport.trace');
  const denied = join(preview, 'unexpected.trace');
  const normalReceipt = join(ordinary, 'installed.json');
  const normalCatalog = join(ordinary, 'available.json');
  const normalLock = join(ordinary, 'chvm.lock');
  const normalExe = join(ordinary, 'installs', label, 'chrome.exe');
  const previewExe = join(preview, 'installs', label, 'chrome.exe');

  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(chvm_|sentry_|npm_config_|node_options$|node_path$|http_proxy$|https_proxy$|all_proxy$|no_proxy$)/i.test(key)));
  Object.assign(env, {
    CI: 'true',
    NO_COLOR: '1',
    CHVM_ERROR_REPORTING: '0',
    CHVM_DISABLE_UPDATE_CHECK: '1',
    CHVM_FIXTURE_TRACE: trace,
    CHVM_FIXTURE_DENIED: denied,
    CHVM_FIXTURE_ZIP: zip,
  });

  let invocations = 0;
  function packaged(home, args, allowFixtureTransport = false) {
    invocations++;
    const out = spawnSync(process.execPath, ['--require', preload, cli, ...args], {
      cwd: fixture,
      env: { ...env, CHVM_HOME: home, CHVM_FIXTURE_ALLOW: allowFixtureTransport ? '1' : '' },
      timeout: 8000,
      encoding: 'utf8',
      windowsHide: true,
    });
    if (out.error && phase === 23) {
      phase = ({ EACCES: 61, EPERM: 62, ETIMEDOUT: 63, ENOENT: 64 })[out.error.code] || 65;
    }
    assert.ifError(out.error);
    assert.equal(out.signal, null);
    return out;
  }

  function fixtureRoute(gate, args, allowFixtureTransport = false) {
    // Adapter exists only in this workflow. Nothing is added to the actual
    // package entry point or the user's CLI.
    const enabled = gate === '1';
    if (enabled && args[0] === 'open' && [label, previewRev].includes(args[1])) {
      return { status: 1, stderr: 'The install-only fixture cannot launch.', stdout: '' };
    }
    const previewCommand = enabled && ['install', 'which', 'uninstall'].includes(args[0]) &&
      args[1] === previewRev;
    return packaged(previewCommand ? preview : ordinary, args, previewCommand && allowFixtureTransport);
  }

  function status(run, expected) {
    if (run.status !== expected && phase === 23) {
      const error = run.stderr || '';
      phase = /Could not read the installed Chromium registry/.test(error) ? 71
        : /No installed Chromium snapshot matches/.test(error) ? 72
        : /installs directory is missing or unreadable/.test(error) ? 73
        : /outside the chvm installs directory/.test(error) ? 74
        : /installed Chromium directory is missing or unreadable/.test(error) ? 75
        : /executable is not accessible/.test(error) ? 76
        : /executable is missing/.test(error) ? 77
        : /Offline fixture blocked/.test(error) ? 78
        : /installed Chromium record is invalid/.test(error) ? 79 : 70;
    }
    assert.equal(run.status, expected, run.stderr);
    return run.stdout.trim();
  }
  function assertMissing(path) {
    return assert.rejects(fs.lstat(path), { code: 'ENOENT' });
  }
  const catalog = (revision) => JSON.stringify([{
    version: label, channel: 'Preview', chromium_main_branch_position: Number(revision),
  }]) + '\n';

  try {
    phase = 20;
    await fs.mkdir(dirname(normalExe), { recursive: true });
    for (const name of ['logs', 'profiles', 'tmp']) await fs.mkdir(join(ordinary, name));
    phase = 21;
    await fs.writeFile(normalExe, 'ordinary-inert-control', { flag: 'wx' });
    await fs.writeFile(normalCatalog, catalog(ordinaryRev), { flag: 'wx' });
    await fs.writeFile(join(preview, 'available.json'), catalog(previewRev), { flag: 'wx' });
    await fs.writeFile(normalReceipt, JSON.stringify({
      [label]: { path: dirname(normalExe), revision: ordinaryRev, installedAt: '2026-01-01T00:00:00Z', size: 22 },
    }) + '\n', { flag: 'wx' });
    // Model a previously used ordinary home. An ordinary unknown install
    // can acquire and release its own lock; the stable lock sentinel must
    // already exist and stay byte-for-byte unchanged.
    await fs.writeFile(normalLock, '{"pid":1234,"timestamp":1767225600000}\n', { flag: 'wx' });
    phase = 22;
    const normalPaths = [normalReceipt, normalCatalog, normalExe, normalLock];
    const normalKeys = (await fs.readdir(ordinary)).sort();
    const original = normalPaths.map((path) => readFileSync(path));
    assert.equal(status(fixtureRoute(undefined, ['--version']), 0), version);
    phase = 23;
    const ordinaryLookup = status(fixtureRoute(undefined, ['which', label]), 0);
    if (relative(normalExe, ordinaryLookup)) phase = ordinaryLookup ? 81 : 80;
    assert.equal(relative(normalExe, ordinaryLookup), '');

    phase = 24;
    for (const gate of [undefined, 'true', '01']) {
      const list = JSON.parse(status(fixtureRoute(gate, ['ls', '--json']), 0));
      assert.deepEqual(list.available.map((row) => String(row.chromium_main_branch_position)), [ordinaryRev]);
    }
    phase = 25;
    status(fixtureRoute(undefined, ['which', previewRev]), 1);
    phase = 26;
    status(fixtureRoute(undefined, ['install', previewRev, '--quiet']), 1);
    phase = 27;
    status(fixtureRoute(undefined, ['open', previewRev]), 1);
    phase = 28;
    await assertMissing(trace);
    await assertMissing(denied);

    phase = 30;
    const earlier = invocations;
    assert.match(fixtureRoute('1', ['open', previewRev]).stderr, /cannot launch/);
    assert.match(fixtureRoute('1', ['open', label]).stderr, /cannot launch/);
    assert.equal(invocations, earlier, 'Preview launch must be refused before invoking the packed CLI.');
    phase = 31;
    status(fixtureRoute('1', ['install', previewRev, '--quiet'], true), 0);
    phase = 32;
    assert.equal(await fs.readFile(previewExe, 'utf8'), inert);
    assert.deepEqual((await fs.readFile(trace, 'utf8')).trim().split('\n'), ['metadata', 'archive']);

    phase = 40;
    assert.equal(relative(previewExe, status(fixtureRoute('1', ['which', previewRev]), 0)), '');
    phase = 41;
    status(fixtureRoute('1', ['install', previewRev, '--quiet']), 0);
    status(fixtureRoute(undefined, ['which', previewRev]), 1);
    assert.equal(relative(normalExe, status(fixtureRoute('1', ['which', label]), 0)), '');
    phase = 42;
    const beforeRemove = invocations;
    assert.match(fixtureRoute('1', ['open', previewRev]).stderr, /cannot launch/);
    assert.equal(invocations, beforeRemove);
    assert.deepEqual(normalPaths.map((path) => readFileSync(path)), original);

    phase = 50;
    status(fixtureRoute('1', ['uninstall', previewRev]), 0);
    phase = 51;
    await assertMissing(previewExe);
    phase = 52;
    assert.deepEqual(JSON.parse(await fs.readFile(join(preview, 'installed.json'), 'utf8')), {});
    phase = 53;
    status(fixtureRoute('1', ['which', previewRev]), 1);
    phase = 54;
    assert.deepEqual((await fs.readFile(trace, 'utf8')).trim().split('\n'), ['metadata', 'archive']);
    phase = 55;
    assert.deepEqual(normalPaths.map((path) => readFileSync(path)), original);
    phase = 56;
    assert.deepEqual((await fs.readdir(ordinary)).sort(), normalKeys);
    phase = 57;
    await assertMissing(denied);
  } finally {
    for (const root of [ordinary, preview]) {
      for (const name of await fs.readdir(root)) {
        await fs.rm(join(root, name), { recursive: true, force: true });
      }
    }
  }
}

// Relay fixed failure phases only; paths and child output stay in the fixture.
void main().catch(() => { process.exitCode = phase; });
