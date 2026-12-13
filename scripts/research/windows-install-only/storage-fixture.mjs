import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

const legacyIntegrity = 'sha512-qeUFspbKcNdl8fT3pG98F14uabxPIn6JQ0qaY039meeb9UBTZgRLOXnU2Gn60+ZNEyTL4luEh9gOYPQMXPFBEQ==';
const fixtureVersion = '42.0.0.0';
const ordinaryRev = '900000002';
const previewRev = '900000001';

const [legacyArchive, candidateArchive] = process.argv.slice(2).map((path) => resolve(path));
assert.equal(process.argv.length, 4, 'Pass the legacy and candidate npm archives.');
assert.equal(process.platform, 'win32', 'Run on stock Windows; do not spoof the host.');
assert.equal(process.arch, 'x64', 'Run with native x64 Node.');
assert.notEqual(legacyArchive, candidateArchive);
const legacyBytes = await readFile(legacyArchive);
assert.equal('sha512-' + createHash('sha512').update(legacyBytes).digest('base64'), legacyIntegrity);

const scratch = await realpath(await mkdtemp(join(tmpdir(), 'chvm-namespace-')));
try {
  const config = join(scratch, 'npmrc');
  const globalConfig = join(scratch, 'global-npmrc');
  await writeFile(config, '', { flag: 'wx' });
  await writeFile(globalConfig, '', { flag: 'wx' });
  const npmEntry = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  await lstat(npmEntry);
  const npmEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(npm_config_|chvm_|sentry_|node_options$|node_path$|http_proxy$|https_proxy$|all_proxy$)/i.test(name)));
  Object.assign(npmEnv, {
    npm_config_userconfig: config,
    npm_config_globalconfig: globalConfig,
    npm_config_cache: join(scratch, 'npm-cache'),
    CI: 'true',
    NO_COLOR: '1',
    CHVM_DISABLE_UPDATE_CHECK: '1',
  });

  function npm(args, cwd, home) {
    const result = spawnSync(process.execPath, [npmEntry, ...args], {
      cwd,
      env: { ...npmEnv, ...(home ? { CHVM_HOME: home } : {}) },
      timeout: 30000,
      encoding: 'utf8',
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.ok(Number.isInteger(result.status));
    return result;
  }

  async function setupClient(label, archive) {
    const client = join(scratch, label);
    await mkdir(client);
    await writeFile(join(client, 'package.json'), '{"name":"chvm-namespace-fixture","version":"0.0.0","private":true}\n');
    const result = npm(['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--no-save', '--no-package-lock', archive], client);
    assert.equal(result.status, 0, result.stderr);
    await lstat(join(client, 'node_modules', '.bin', 'chvm.cmd'));
    return client;
  }
  const oldClient = await setupClient('legacy', legacyArchive);
  const newClient = await setupClient('candidate', candidateArchive);

  // Structural fixture only. This function grants no race/reparse/ACL trust
  // outside the immediate directories made under our disposable workspace.
  async function admitSiblings(ordinary, preview) {
    const [left, right] = await Promise.all([ordinary, preview].map(async (path) => {
      const meta = await lstat(path);
      if (!meta.isDirectory() || meta.isSymbolicLink()) throw new Error('Not a direct directory.');
      const canonical = await realpath(path);
      if (relative(path, canonical) || relative(scratch, dirname(canonical))) {
        throw new Error('Not an immediate fixture root.');
      }
      return canonical;
    }));
    if (!relative(left, right)) throw new Error('The two fixture roots overlap.');
    return { ordinary: left, preview: right };
  }

  async function makeFixture(root, revision, text) {
    const installDir = join(root, 'installs', fixtureVersion);
    await mkdir(installDir, { recursive: true });
    for (const name of ['tmp', 'logs', 'profiles']) await mkdir(join(root, name));
    const canonical = await realpath(installDir);
    const bin = join(canonical, 'chrome.exe');
    // Deliberately plain text, not a runnable image or a browser.
    await writeFile(bin, text, { flag: 'wx' });
    const receipt = join(root, 'installed.json');
    await writeFile(receipt, JSON.stringify({
      [fixtureVersion]: { path: canonical, revision, size: text.length, installedAt: '2026-01-01T00:00:00Z' },
    }) + '\n', { flag: 'wx' });
    return { bin, receipt, canonical, root };
  }
  const ordinary = await makeFixture(join(scratch, 'ordinary'), ordinaryRev, 'ordinary inert marker');
  const preview = await makeFixture(join(scratch, 'preview'), previewRev, 'preview inert marker');
  const roots = await admitSiblings(ordinary.root, preview.root);
  const before = await Promise.all([ordinary.receipt, ordinary.bin, preview.receipt, preview.bin].map((p) => readFile(p)));

  function run(client, root, ...args) {
    return npm(['exec', '--offline', '--yes=false', '--', 'chvm', ...args], client, root);
  }

  const oldVersion = run(oldClient, roots.ordinary, '--version');
  assert.equal(oldVersion.status, 0, oldVersion.stderr);
  assert.equal(oldVersion.stdout.trim(), '1.19.1');
  const currentPackage = JSON.parse(await readFile(join(newClient, 'node_modules', 'chvm', 'package.json'), 'utf8'));
  const newVersion = run(newClient, roots.ordinary, '--version');
  assert.equal(newVersion.status, 0, newVersion.stderr);
  assert.equal(newVersion.stdout.trim(), currentPackage.version);

  function assertLookup(r, fixture) {
    assert.equal(r.status, 0, r.stderr);
    assert.equal(relative(fixture.bin, r.stdout.trim()), '');
  }
  function assertRejected(r, message) {
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, message);
  }

  for (const client of [oldClient, newClient]) {
    assertLookup(run(client, roots.ordinary, 'which', fixtureVersion), ordinary);
    assertRejected(run(client, roots.ordinary, 'which', previewRev), /No installed Chromium snapshot matches/);
    assertRejected(run(client, roots.ordinary, 'open', previewRev), /Version "[0-9]+" not found/);
    assertRejected(run(client, roots.ordinary, 'uninstall', previewRev), /not installed/);
  }

  function runFixturePreview(...args) {
    // Deliberately not shipped. Only the read/remove actions reach the
    // packaged CLI, through the other CHVM_HOME; never dispatch 'open'.
    if (!['which', 'uninstall'].includes(args[0])) throw new Error('The fixture is install-only.');
    return run(newClient, roots.preview, ...args);
  }
  assertLookup(runFixturePreview('which', fixtureVersion), preview);
  assertLookup(runFixturePreview('which', previewRev), preview);
  assertRejected(runFixturePreview('which', ordinaryRev), /No installed Chromium snapshot matches/);
  assert.throws(() => runFixturePreview('open', previewRev), /install-only/);
  assert.deepEqual(await Promise.all([ordinary.receipt, ordinary.bin, preview.receipt, preview.bin].map((p) => readFile(p))), before);

  await assert.rejects(admitSiblings(ordinary.root, ordinary.root), /overlap/);
  const nested = join(ordinary.root, 'nested');
  await mkdir(nested);
  await assert.rejects(admitSiblings(ordinary.root, nested), /immediate fixture root/);
  await assert.rejects(admitSiblings(nested, ordinary.root), /immediate fixture root/);
  const junction = join(scratch, 'junction');
  await symlink(ordinary.root, junction, 'junction');
  await assert.rejects(admitSiblings(ordinary.root, junction), /direct directory|immediate fixture root|overlap/);
  assert.deepEqual(await Promise.all([ordinary.receipt, ordinary.bin, preview.receipt, preview.bin].map((p) => readFile(p))), before);

  const removed = runFixturePreview('uninstall', previewRev);
  assert.equal(removed.status, 0, removed.stderr);
  assert.deepEqual(JSON.parse(await readFile(preview.receipt, 'utf8')), {});
  await assert.rejects(lstat(preview.canonical), { code: 'ENOENT' });
  assert.deepEqual(await Promise.all([ordinary.receipt, ordinary.bin].map((p) => readFile(p))), before.slice(0, 2));
  assertLookup(run(oldClient, roots.ordinary, 'which', fixtureVersion), ordinary);
  console.log('Standalone namespace fixture: legacy/current npm shims isolated; zero browser executions.');
} finally {
  await rm(scratch, { recursive: true, force: true });
}
