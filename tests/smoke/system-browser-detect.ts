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

const chromeApp = '/Applications/Google Chrome.app';
const chromePlistPath = chromeApp + '/Contents/Info.plist';
const chromeBinaryPath = chromeApp + '/Contents/MacOS/Google Chrome';
function chromeIdentity() {
  return [chromePlistPath, chromeBinaryPath].map(path => {
    const { dev, ino, mtimeMs, size } = statSync(path);
    return [dev, ino, mtimeMs, size];
  });
}
const installedChromeIdentity = actualHost === 'darwin/arm64' ? chromeIdentity() : undefined;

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

  if (installedChromeIdentity) {
    assert.deepEqual(v2.observations.slice(0, -1), report.observations);
    const chrome = v2.observations.at(-1);
    assert.equal(chrome.provider, 'chrome-system');
    if (chrome.state !== 'found') {
      // Public vendor identity from the fixed stock image only, never user files.
      const signer = spawnSync('/usr/bin/codesign', ['--display', '--verbose=4', chromeApp], {
        encoding: 'utf8', timeout: 5_000,
      });
      console.error(signer.stderr.split('\n').filter(
        line => /^(Identifier|Authority|TeamIdentifier|Signature)=/.test(line),
      ).join('\n'));
      for (const [label, args] of [
        ['plain', ['--verify']],
        ['strict-all', ['--verify', '--strict', '--all-architectures']],
        ['publisher', ['--verify', '--strict', '--all-architectures',
          '-R=anchor apple generic and identifier = "com.google.Chrome" and ' +
          'certificate 1[field.1.2.840.113635.100.6.2.6] and ' +
          'certificate leaf[field.1.2.840.113635.100.6.1.13] and ' +
          'certificate leaf[subject.OU] = "EQHXZ8M8AV"']],
      ] as const) {
        const verified = spawnSync('/usr/bin/codesign', [...args, chromeApp], {
          encoding: 'utf8', timeout: 20_000,
        });
        console.error(label + ' status=' + verified.status + ': ' +
          (verified.stderr ?? '').replaceAll(chromeApp, '[stock Chrome]').trim().slice(0, 800));
      }
    }
    assert.equal(chrome.state, 'found', 'Expected the stock signed Chrome app: ' + JSON.stringify(chrome));
    assert.ok(chrome.artifactArchitectures.includes('arm64'));
    assert.match(chrome.version, /^\d+\.\d+\.\d+\.\d+$/);
    assert.ok(human.includes('chrome-system  ' + chrome.version));
    const info = spawnSync('/usr/libexec/PlistBuddy', [
      '-c', 'Print CFBundleShortVersionString', chromePlistPath,
    ], { encoding: 'utf8', timeout: 5_000 });
    assert.equal(info.status, 0);
    assert.equal(info.stdout.trim(), chrome.version);
    assert.deepEqual(chromeIdentity(), installedChromeIdentity, 'Installed Chrome must be left unchanged');
    console.log(JSON.stringify({ provider: chrome.provider, version: chrome.version,
      artifactArchitectures: chrome.artifactArchitectures, metadataOnly: true }));
  } else {
    assert.deepEqual(v2.observations, report.observations);
    assert.ok(!human.includes('chrome-system'));
  }
  assert.deepEqual(readdirSync(home), [], 'detect must not write state');
  console.log(json.trimEnd());
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
