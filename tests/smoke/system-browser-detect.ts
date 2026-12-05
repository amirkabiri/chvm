import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
  assert.ok(run().includes(expectedProvider));
  assert.deepEqual(readdirSync(home), [], 'detect must not write state');
  console.log(json.trimEnd());
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
