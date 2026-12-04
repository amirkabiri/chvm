import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'chvm-packed-'));
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const parse = output => JSON.parse(output.trim());

try {
  const npmCli = process.env.npm_execpath;
  assert.ok(npmCli && npmCli.endsWith('npm-cli.js'), 'Run with npm run test:pack');
  const config = join(scratch, 'npmrc');
  writeFileSync(config, '');
  const npm = (args, cwd, extraEnv = {}) =>
    execFileSync(process.execPath, [npmCli, ...args], {
      cwd,
      encoding: 'utf8',
      timeout: 60_000,
      env: {
        ...process.env,
        npm_config_userconfig: config,
        npm_config_cache: join(scratch, 'npm-cache'),
        NO_COLOR: '1',
        ...extraEnv,
      },
    });

  const source = readJson(join(repo, 'package.json'));
  const packed = parse(npm(['pack', '--ignore-scripts', '--json', '--pack-destination', scratch], repo));
  assert.equal(packed.length, 1);
  const [tarball] = packed;
  assert.equal(tarball.name, 'chvm');
  assert.equal(tarball.version, source.version);
  assert.equal(tarball.filename, `chvm-${source.version}.tgz`);
  const tarballPath = join(scratch, tarball.filename);
  const digest = createHash('sha512').update(readFileSync(tarballPath)).digest('base64');
  assert.equal(tarball.integrity, `sha512-${digest}`, 'Package bytes do not match npm pack integrity');
  const required = ['package.json', 'dist/cli.cjs', 'README.md', 'CHANGELOG.md'];
  const allowed = new Set([...required, 'LICENSE', 'LICENSE.md', 'LICENSE.txt']);
  const members = tarball.files.map(file => file.path);
  for (const file of required) assert.ok(members.includes(file), `Missing package file: ${file}`);
  for (const file of members) assert.ok(allowed.has(file), `Unexpected package file: ${file}`);

  for (const label of ['consumer', 'consumer with spaces']) {
    const consumer = join(scratch, label);
    mkdirSync(consumer);
    writeFileSync(join(consumer, 'package.json'), JSON.stringify({ private: true }));
    npm(
      ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund',
        '--no-save', '--no-package-lock', tarballPath],
      consumer
    );

    const installed = join(consumer, 'node_modules', 'chvm');
    const manifest = readJson(join(installed, 'package.json'));
    assert.equal(manifest.name, 'chvm');
    assert.equal(manifest.version, source.version);
    assert.ok(['dist/cli.cjs', './dist/cli.cjs'].includes(manifest.bin?.chvm), 'Unexpected chvm bin target');
    assert.ok(existsSync(join(installed, 'dist', 'cli.cjs')), 'Missing installed CLI');
    const shim = process.platform === 'win32' ? 'chvm.cmd' : 'chvm';
    assert.ok(existsSync(join(consumer, 'node_modules', '.bin', shim)), 'Missing npm bin shim');

    const home = join(consumer, 'isolated browser home');
    const run = (...args) =>
      npm(['exec', '--offline', '--yes=false', '--', 'chvm', ...args], consumer, { CHVM_HOME: home });
    assert.equal(run('--version').trim(), source.version);
    assert.match(run('--help'), /Usage: chvm/);
    assert.deepEqual(parse(run('ls', '--json')), { available: [], installed: {} });
    console.log(`Verified installed chvm@${source.version} in ${label}`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
