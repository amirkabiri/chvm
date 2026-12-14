import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acceptPreparedCandidate, describePreparedContext } from '../../release/accept-prepared-candidate.mjs';

const gitEnv = {
  PATH: process.env.PATH, LANG: 'C.UTF-8', LC_ALL: 'C',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Inert Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Inert Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};
const root = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'chvm-raw-admission-'));
const cwd = join(root, 'package');
mkdirSync(cwd);
writeFileSync(join(root, 'empty-global-npmrc'), '');
mkdirSync(join(cwd, 'dist'));
const write = (name, value) => writeFileSync(join(cwd, name), value, { flag: 'wx' });
write('package.json', JSON.stringify({ name: 'chvm', version: '0.0.1', files: ['dist/*', 'CHANGELOG.md'] }) + '\n');
write('dist/cli.cjs', '// inert fixture, deliberately never executed\n');
write('README.md', 'Inert fixture README\n');
write('CHANGELOG.md', 'Inert fixture changelog\n');
write('LICENSE', 'Inert fixture license\n');
write('.releaserc.json', '{}\n');
const git = (...args) => execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8', timeout: 10_000 }).trim();
git('init', '-q', '--initial-branch=fixture');
git('add', '--', '.');
git('-c', 'commit.gpgsign=false', 'commit', '-qm', 'Fixture only');
git('tag', 'v0.0.0');
const gitHead = git('rev-parse', 'HEAD');
const lastRelease = { gitHead, gitTag: 'v0.0.0' };
const nextRelease = { gitHead, gitTag: 'v0.0.1', version: '0.0.1', notes: 'Fixture only' };
const manifest = describePreparedContext(cwd, lastRelease, nextRelease);
function pack(label) {
  const destination = join(root, label);
  mkdirSync(destination);
  execFileSync('npm', ['pack', '--offline', '--ignore-scripts', '--pack-destination', destination], {
    cwd, env: {
      PATH: process.env.PATH, HOME: root, LANG: 'C.UTF-8', LC_ALL: 'C',
      npm_config_userconfig: '/dev/null', npm_config_globalconfig: join(root, 'empty-global-npmrc'),
      npm_config_cache: join(root, 'cache'), npm_config_audit: 'false', npm_config_update_notifier: 'false',
    }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000,
  });
  const tarball = join(destination, 'chvm-0.0.1.tgz');
  const archive = readFileSync(tarball);
  const expectedIntegrity = 'sha512-' + createHash('sha512').update(archive).digest('base64');
  const entries = execFileSync('tar', ['-tzf', '-'], { input: archive, encoding: 'utf8', timeout: 10_000 })
    .trim().split('\n').sort();
  return { entries, candidate: { cwd, lastRelease, nextRelease, descriptor: { ...manifest, integrity: expectedIntegrity },
    expectedIntegrity, tarball } };
}

const assetNames = ['CHANGELOG.md', 'README.md', 'dist/cli.cjs', 'package.json'];
const ordinaryNames = [...assetNames, 'LICENSE'].map(name => 'package/' + name).sort();
const ordinary = pack('ordinary');
assert.deepEqual(ordinary.entries, ordinaryNames);
const assets = acceptPreparedCandidate(ordinary.candidate);
assert.deepEqual([...assets.keys()].sort(), assetNames);
for (const name of assetNames) assert.deepEqual(assets.get(name), readFileSync(join(cwd, name)));

const extra = 'dist/chvm-storage-win32-x64.exe';
write(extra, 'This is plain fixture text, not an executable.\n');
const modified = pack('with-inert-member');
assert.deepEqual(modified.entries, [...ordinaryNames, 'package/' + extra].sort());
assert.notEqual(modified.candidate.expectedIntegrity, ordinary.candidate.expectedIntegrity);
assert.throws(() => acceptPreparedCandidate(modified.candidate), /Unexpected or non-regular package member/);
console.log('Stable raw admission accepted four normal assets and rejected an independently hashed inert extra member.');
