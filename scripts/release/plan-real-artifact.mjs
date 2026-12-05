import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import semanticRelease from 'semantic-release';
import { prepare as prepareChangelog } from '@semantic-release/changelog';
import { prepare as prepareNpm } from '@semantic-release/npm';
import { prepareArtifact } from './npm-artifact.mjs';

const canonical = 'https://github.com/amirkabiri/chvm.git';
const expected = [
  '@semantic-release/commit-analyzer', '@semantic-release/release-notes-generator',
  '@semantic-release/changelog', '@semantic-release/npm',
  './scripts/release/npm-artifact.mjs', '@semantic-release/github', '@semantic-release/git',
];
const source = process.cwd();
const output = resolve(process.argv[2] ?? '');
assert.ok(process.argv[2], 'Pass a fresh output directory');
assert.notEqual(output, source, 'Output must not be the checkout');
const scratch = mkdtempSync(join(tmpdir(), 'chvm-release-shadow-'));
const mirror = join(scratch, 'source.git');
const work = join(scratch, 'candidate');
const env = {
  PATH: process.env.PATH,
  LANG: 'C.UTF-8',
  HOME: join(scratch, 'home'),
  TMPDIR: scratch,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  GIT_ALLOW_PROTOCOL: 'file',
  npm_config_cache: join(scratch, 'npm-cache'),
  npm_config_offline: 'true',
  npm_config_ignore_scripts: 'true',
};
const git = (args, cwd, options = env) => {
  const result = spawnSync('git', args, {
    cwd, env: options, encoding: 'utf8', timeout: 30_000, maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Local Git mirror command failed: ' + result.stderr);
  return result.stdout.trim();
};
const hash = input => createHash('sha256').update(input).digest('hex');
const hashFile = path => hash(readFileSync(path));
function seal(path, restore = false) {
  if (restore) chmodSync(path, 0o755);
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) seal(child, restore);
    else if (!restore) {
      assert.ok(entry.isFile(), 'The sealed mirror must contain only regular files');
      chmodSync(child, 0o444);
    }
  }
  if (!restore) chmodSync(path, 0o555);
}

let sealed = false;
let artifact;
try {
  mkdirSync(env.HOME);
  const policyPath = join(source, '.releaserc.json');
  const policy = JSON.parse(readFileSync(policyPath, 'utf8'));
  assert.deepEqual(Object.keys(policy).sort(), ['branches', 'plugins']);
  assert.deepEqual(policy.branches, ['main']);
  assert.deepEqual(policy.plugins.map(entry => Array.isArray(entry) ? entry[0] : entry), expected);
  const [analyzer, notes, changelog, npm] = policy.plugins;
  assert.deepEqual(changelog[1], { changelogFile: 'CHANGELOG.md' });
  assert.deepEqual(npm[1], { npmPublish: false });

  const sourceSha = git(['rev-parse', 'HEAD'], source);
  const versionManifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
  assert.equal(versionManifest.repository.url.replace(/^git\+/, ''), canonical);
  for (const hook of ['preversion', 'version', 'postversion']) {
    assert.equal(versionManifest.scripts?.[hook], undefined, 'Unexpected version hook: ' + hook);
  }

  git(['clone', '--mirror', '--no-hardlinks', source, mirror], scratch);
  git(['--git-dir=' + mirror, 'update-ref', 'refs/heads/main', sourceSha], scratch);
  git(['--git-dir=' + mirror, 'symbolic-ref', 'HEAD', 'refs/heads/main'], scratch);
  const before = git(['--git-dir=' + mirror, 'show-ref'], scratch);
  seal(mirror);
  sealed = true;

  git(['clone', '--no-hardlinks', '--branch', 'main', mirror, work], scratch);
  git(['remote', 'set-url', 'origin', canonical], work);
  symlinkSync(join(source, 'node_modules'), join(work, 'node_modules'), 'dir');
  const localOnly = {
    ...env,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'url.' + pathToFileURL(mirror).href + '.insteadOf',
    GIT_CONFIG_VALUE_0: canonical,
  };
  const date = new Date(git(['show', '-s', '--format=%cI', 'HEAD'], work)).toISOString().slice(0, 10);
  notes[1].writerOpts = {
    ...notes[1].writerOpts,
    finalizeContext: context => ({ ...context, date }),
  };
  // semantic-release does Git push checks even in dry-run. Its only allowed
  // transport resolves the real URL to the sealed local mirror, not GitHub.
  const result = await semanticRelease({
    ci: false, dryRun: true, repositoryUrl: canonical, plugins: [analyzer, notes],
  }, { cwd: work, env: localOnly });
  assert.equal(git(['--git-dir=' + mirror, 'show-ref'], scratch), before);
  assert.equal(git(['rev-parse', 'HEAD'], source), sourceSha);
  if (!result) {
    console.log('Shadow plan has no release candidate.');
  } else {
    const { lastRelease, nextRelease } = result;
    assert.equal(nextRelease.gitHead, sourceSha);
    assert.match(nextRelease.notes, /https:\/\/github\.com\/amirkabiri\/chvm\//);
    const ctx = { cwd: work, env: localOnly, nextRelease,
      logger: { log() {} }, stdout: process.stdout, stderr: process.stderr };
    await prepareChangelog(changelog[1], ctx);
    await prepareNpm(npm[1], ctx);
    // Enable fixed npm lifecycle only for the real build and fixture verification.
    const build = { ...localOnly, npm_config_ignore_scripts: 'false' };
    artifact = await prepareArtifact(work, nextRelease.version, build);
    mkdirSync(output);
    copyFileSync(artifact.path, join(output, 'release-candidate.tgz'));
    const descriptor = {
      sourceSha, notesDate: date, lastTag: lastRelease.gitTag, lastTagSha: lastRelease.gitHead,
      version: nextRelease.version, tag: nextRelease.gitTag, notesHash: hash(nextRelease.notes),
      packageHash: hashFile(join(work, 'package.json')),
      changelogHash: hashFile(join(work, 'CHANGELOG.md')),
      policyHash: hashFile(policyPath),
      integrity: artifact.integrity,
    };
    writeFileSync(join(output, 'descriptor.json'), JSON.stringify(descriptor, null, 2) + '\n');
    console.log('Shadow plan produced ' + descriptor.version + ' and ' + descriptor.integrity);
  }
  assert.equal(git(['--git-dir=' + mirror, 'show-ref'], scratch), before);
  assert.equal(git(['status', '--porcelain'], source), '');
  console.log('Source checkout and local mirror refs unchanged; no tags or network writes.');
} finally {
  if (artifact) rmSync(artifact.directory, { recursive: true, force: true });
  if (sealed) seal(mirror, true);
  rmSync(scratch, { recursive: true, force: true });
}
