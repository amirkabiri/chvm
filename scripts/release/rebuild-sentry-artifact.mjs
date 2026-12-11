import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [name, destination] = process.argv.slice(2);
assert.ok(name && destination, 'Supply an exact release tarball and a fresh output directory');
const root = process.cwd();
const version = process.env.CANDIDATE_VERSION;
const integrity = process.env.CANDIDATE_INTEGRITY;
const source = process.env.CANDIDATE_SOURCE;
assert.match(version ?? '', /^\d+\.\d+\.\d+$/);
assert.match(integrity ?? '', /^sha512-[A-Za-z0-9+/]{86}==$/);
assert.match(source ?? '', /^[0-9a-f]{40}$/);
const baseEnv = { PATH: process.env.PATH, LANG: 'C.UTF-8', LC_ALL: 'C' };
const run = (binary, args) => execFileSync(binary, args, { env: baseEnv, timeout: 15_000 });
assert.equal(run('git', ['rev-parse', 'HEAD']).toString().trim(), source);

const limit = 32 * 1024 * 1024;
const tarball = readFileSync(name);
assert.ok(tarball.length > 0 && tarball.length <= limit);
assert.equal('sha512-' + createHash('sha512').update(tarball).digest('base64'), integrity);
const readMember = member => execFileSync('tar', ['-xOzf', '-', '--', 'package/' + member], {
  env: baseEnv, input: tarball, maxBuffer: limit, timeout: 15_000,
});
const publishedCli = readMember('dist/cli.cjs');
const packageBytes = readMember('package.json');
const manifest = JSON.parse(packageBytes);
assert.equal(manifest.name, 'chvm');
assert.equal(manifest.version, version);

const work = mkdtempSync(join(tmpdir(), 'chvm-sentry-build-'));
try {
  cpSync(join(root, 'src'), join(work, 'src'), { recursive: true, errorOnExist: true });
  for (const file of ['tsup.config.ts', 'tsconfig.json']) {
    cpSync(join(root, file), join(work, file), { errorOnExist: true });
  }
  mkdirSync(join(work, 'scripts', 'release'), { recursive: true });
  const buildInputs = [
    join('scripts', 'release', 'seed-sentry-debug-id.mjs'),
    // tsup embeds the exact reviewed stager source. Do not copy other scripts.
    join('scripts', 'stage-mac-arm-historical-archive.py'),
  ];
  for (const file of buildInputs) {
    cpSync(join(root, file), join(work, file), { errorOnExist: true });
  }
  writeFileSync(join(work, 'package.json'), packageBytes, { flag: 'wx' });
  symlinkSync(join(root, 'node_modules'), join(work, 'node_modules'), 'dir');
  const home = join(work, '.home');
  mkdirSync(home);
  execFileSync('npm', ['run', 'build:release'], {
    cwd: work, timeout: 180_000, maxBuffer: 8 * 1024 * 1024, stdio: 'pipe',
    env: { ...baseEnv, HOME: home, npm_config_cache: join(home, 'npm'), npm_config_offline: 'true' },
  });
  const rebuiltCli = readFileSync(join(work, 'dist', 'cli.cjs'));
  assert.ok(rebuiltCli.equals(publishedCli),
    'Rebuilt Sentry bundle differs from the already-tested release artifact');
  const mapBytes = readFileSync(join(work, 'dist', 'cli.cjs.map'));
  const map = JSON.parse(mapBytes);
  assert.equal(map.version, 3);
  assert.equal(typeof map.mappings, 'string');
  assert.ok(map.mappings.length > 0);
  const id = /^\/\/# debugId=([^\r\n]+)$/m.exec(rebuiltCli.toString('utf8'))?.[1];
  assert.match(id ?? '', /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i);
  assert.equal(map.debug_id ?? map.debugId, id);
  assert.equal(map.sourceRoot ?? '', '');
  assert.ok(Array.isArray(map.sources) && map.sources.length > 0);
  for (const path of map.sources) {
    // tsup's linked dependency source names are relative. Never publish host paths.
    assert.ok(typeof path === 'string' && !/[\\:]/.test(path) && !path.startsWith('/'));
  }
  mkdirSync(resolve(destination), { recursive: false });
  writeFileSync(join(destination, 'cli.cjs'), publishedCli, { flag: 'wx' });
  writeFileSync(join(destination, 'cli.cjs.map'), mapBytes, { flag: 'wx' });
  console.log('Sentry upload bundle matches the verified candidate byte for byte.');
} finally {
  rmSync(work, { recursive: true, force: true });
}
