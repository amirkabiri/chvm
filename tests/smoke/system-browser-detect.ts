import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const nodeDir = dirname(process.execPath);
const npmCli = process.platform === 'win32'
  ? join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js')
  : join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
assert.ok(existsSync(npmCli), 'Expected the npm CLI from the workflow Node installation');
const expectedHost = process.argv[2];
const actualHost = process.platform + '/' + process.arch;
assert.equal(actualHost, expectedHost);
const expectedProvider = actualHost === 'win32/x64' ? 'edge-system' :
  actualHost === 'darwin/arm64' ? 'safari-system' : undefined;
assert.ok(expectedProvider, 'Smoke must run on a declared system-browser host');

const firefoxApp = '/Applications/Firefox.app';
const firefoxPlistPath = firefoxApp + '/Contents/Info.plist';
const firefoxBinaryPath = firefoxApp + '/Contents/MacOS/firefox';
function firefoxIdentity() {
  return [firefoxPlistPath, firefoxBinaryPath].map(path => {
    const { dev, ino, mtimeMs, size } = statSync(path);
    return [dev, ino, mtimeMs, size];
  });
}
const installedFirefoxIdentity = actualHost === 'darwin/arm64' && existsSync(firefoxApp) ?
  firefoxIdentity() : undefined;

const scratch = mkdtempSync(join(tmpdir(), 'chvm-detect-'));
try {
  const home = join(scratch, 'chvm home');
  const consumer = join(scratch, 'consumer');
  const config = join(scratch, 'npmrc');
  mkdirSync(home);
  mkdirSync(consumer);
  writeFileSync(config, '');
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ private: true }));
  function npm(args: string[], cwd: string) {
    const result = spawnSync(process.execPath, [npmCli, ...args], {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env, CHVM_HOME: home, NO_COLOR: '1',
        npm_config_cache: join(scratch, 'npm-cache'), npm_config_userconfig: config,
      },
      timeout: 60_000,
      windowsHide: true,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  const [artifact] = JSON.parse(npm([
    'pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', scratch,
  ], repo));
  assert.equal(artifact.name, 'chvm');
  assert.match(artifact.filename, /^chvm-\d+\.\d+\.\d+\.tgz$/);
  npm([
    'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund',
    '--no-save', '--no-package-lock', join(scratch, artifact.filename),
  ], consumer);
  const run = (...args: string[]) =>
    npm(['exec', '--offline', '--yes=false', '--', 'chvm', 'detect', ...args], consumer);
  const json = run('--json');
  const report = JSON.parse(json);
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.kind, 'system-browser-discovery');
  assert.equal(report.hostSupported, true);
  assert.equal(report.target.platform + '/' + report.target.arch, expectedHost);
  assert.ok(Array.isArray(report.observations));
  assert.ok(!report.observations.some((item: object) => Object.hasOwn(item, 'path')));
  const expected = report.observations.find((item: { provider: string }) => item.provider === expectedProvider);
  assert.equal(expected?.state, 'found', 'Expected signed, preinstalled browser; got ' + json);
  assert.match(expected.version, /^\d+(?:\.\d+)+$/);
  assert.ok(expected.artifactArchitectures.includes(process.arch));
  assert.deepEqual(
    report.observations.map((item: { provider: string }) => item.provider),
    actualHost === 'darwin/arm64' ? ['safari-system', 'safari-tp'] : ['edge-system'],
    'Existing version 1 consumers must see the same providers',
  );
  assert.deepEqual(JSON.parse(run('--json', '--json-version', '1')), report);
  const v2 = JSON.parse(run('--json', '--json-version', '2'));
  assert.equal(v2.schemaVersion, 2);
  assert.ok(!v2.observations.some((item: object) => Object.hasOwn(item, 'path')));
  const human = run();
  assert.ok(human.includes(expectedProvider));

  if (actualHost === 'darwin/arm64') {
    assert.deepEqual(v2.observations.slice(0, -1), report.observations);
    const firefox = v2.observations.at(-1);
    assert.equal(firefox.provider, 'firefox-system');
    if (!installedFirefoxIdentity) {
      assert.equal(firefox.state, 'not-found');
      assert.ok(human.includes('firefox-system  not found'));
    } else {
      assert.equal(firefox.state, 'found', 'Expected the stock signed Firefox app: ' + JSON.stringify(firefox));
      assert.ok(firefox.artifactArchitectures.includes('arm64'));
      assert.match(firefox.version, /^\d+(?:\.\d+){1,3}$/);
      assert.ok(human.includes('firefox-system  ' + firefox.version));
      const info = spawnSync('/usr/libexec/PlistBuddy', [
        '-c', 'Print CFBundleShortVersionString', firefoxPlistPath,
      ], { encoding: 'utf8', timeout: 5_000 });
      assert.equal(info.status, 0);
      assert.equal(info.stdout.trim(), firefox.version);
      assert.deepEqual(firefoxIdentity(), installedFirefoxIdentity, 'Installed Firefox must be left unchanged');
      console.log(JSON.stringify({ provider: firefox.provider, version: firefox.version,
        artifactArchitectures: firefox.artifactArchitectures, metadataOnly: true }));
    }
  } else {
    assert.deepEqual(v2.observations, report.observations);
    assert.ok(!human.includes('firefox-system'));
  }
  assert.deepEqual(readdirSync(home), [], 'detect must not write state');
  console.log(json.trimEnd());
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
