import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import semanticRelease from 'semantic-release';
import { prepare as prepareChangelog } from '@semantic-release/changelog';
import { prepare as prepareNpm } from '@semantic-release/npm';

const script = fileURLToPath(import.meta.url);
const repo = dirname(dirname(dirname(script)));
const canonical = 'https://github.com/amirkabiri/chvm.git';
const policyPath = '.releaserc.json';
const changelogPath = 'CHANGELOG.md';
const expectedPluginNames = [
  '@semantic-release/commit-analyzer', '@semantic-release/release-notes-generator',
  '@semantic-release/changelog', '@semantic-release/npm',
  './scripts/release/npm-artifact.mjs', '@semantic-release/github', '@semantic-release/git',
];

function requireSupportedPolicy(policy) {
  // A different branch topology or hook order needs a separately tested planner.
  assert.deepEqual(Object.keys(policy).sort(), ['branches', 'plugins']);
  assert.deepEqual(policy.branches, ['main']);
  assert.deepEqual(policy.plugins.map(entry => Array.isArray(entry) ? entry[0] : entry),
    expectedPluginNames);
  assert.deepEqual(policy.plugins[3][1], { npmPublish: false });
}

function scrubbedEnv(root, mirror) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    ['PATH', 'LANG', 'LC_ALL', 'TMPDIR'].includes(key)
  ));
  return {
    ...env,
    HOME: join(root, 'home'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: 'file',
    npm_config_offline: 'true',
    npm_config_ignore_scripts: 'true',
    npm_config_cache: join(root, 'npm-cache'),
    ...(mirror ? {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'url.' + pathToFileURL(mirror).href + '.insteadOf',
      GIT_CONFIG_VALUE_0: canonical,
    } : {}),
  };
}

function exec(executable, args, cwd, env) {
  const result = spawnSync(executable, args, {
    cwd, env, encoding: 'utf8', timeout: 30_000, maxBuffer: 2 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(executable + ' failed: ' + result.stdout + '\n' + result.stderr);
  }
  return result.stdout.trim();
}
const git = (args, cwd, env) => exec('git', args, cwd, env);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const hashFile = path => hash(readFileSync(path));
function mirrorFiles(path, seal = false) {
  const out = {};
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const file = join(path, entry.name);
    if (entry.isDirectory()) {
      for (const [key, value] of Object.entries(mirrorFiles(file, seal))) {
        out[entry.name + '/' + key] = value;
      }
      if (seal) chmodSync(file, 0o555);
    } else {
      out[entry.name] = hashFile(file);
      if (seal) chmodSync(file, 0o444);
    }
  }
  if (seal) chmodSync(path, 0o555);
  return out;
}
function unlockMirror(path) {
  chmodSync(path, 0o755);
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.isDirectory()) unlockMirror(join(path, entry.name));
  }
}

function freezeWallDate(date) {
  const RealDate = Date;
  const now = RealDate.parse(date + 'T00:03:00Z');
  globalThis.Date = class extends RealDate {
    constructor(...args) { if (args.length) super(...args); else super(now); }
    static now() { return now; }
  };
}

function makeDescriptor(cwd, context) {
  const { lastRelease, nextRelease } = context;
  return {
    sourceSha: nextRelease.gitHead,
    lastTag: lastRelease.gitTag,
    lastTagSha: lastRelease.gitHead,
    version: nextRelease.version,
    nextTag: nextRelease.gitTag,
    notesHash: hash(nextRelease.notes),
    packageHash: hashFile(join(cwd, 'package.json')),
    changelogHash: hashFile(join(cwd, changelogPath)),
    policyHash: hashFile(join(cwd, policyPath)),
  };
}

function verifyDescriptor(planned, prepared) {
  const keys = [
    'changelogHash', 'lastTag', 'lastTagSha', 'nextTag', 'notesHash',
    'packageHash', 'policyHash', 'sourceSha', 'version',
  ];
  assert.deepEqual(Object.keys(planned).sort(), keys, 'Incomplete or unknown plan fields');
  assert.deepEqual(Object.keys(prepared).sort(), keys, 'Incomplete or unknown prepare fields');
  for (const key of keys) {
    assert.equal(prepared[key], planned[key], 'Release plan mismatch: ' + key);
  }
}

async function worker([mode, root, mirror, work, output, wallDate, usePinnedDate]) {
  freezeWallDate(wallDate);
  const env = scrubbedEnv(root, mirror);
  const policy = JSON.parse(readFileSync(join(work, policyPath), 'utf8'));
  requireSupportedPolicy(policy);
  const [analyzer, notes, changelog, npm] = policy.plugins;
  if (usePinnedDate === 'yes') {
    const commitDate = git(['show', '-s', '--format=%cI', 'HEAD'], work, env);
    const date = new Date(commitDate).toISOString().slice(0, 10);
    notes[1].writerOpts = { ...notes[1].writerOpts, finalizeContext: value => ({ ...value, date }) };
  }
  // In dry-run semantic-release still checks git push and verifyConditions.
  // Git URLs can only use the local sealed mirror; omit auth/write plugins.
  const options = { ci: false, repositoryUrl: canonical };
  const save = value => writeFileSync(output, JSON.stringify(value));
  if (mode === 'plan') {
    const result = await semanticRelease({ ...options, dryRun: true, plugins: [analyzer, notes] },
      { cwd: work, env });
    if (!result) { save(false); return; }
    const context = { cwd: work, env, nextRelease: result.nextRelease,
      logger: { log() {} }, stdout: process.stdout, stderr: process.stderr };
    await prepareChangelog(changelog[1], context);
    await prepareNpm(npm[1], context);
    save(makeDescriptor(work, result));
    return;
  }
  assert.equal(mode, 'reference');
  // Reference the real prepare pipeline at the same plugin position as the
  // production candidate hook. Stop before tag creation or git/gitHub plugins.
  const stop = new Error('Intentional stop after release prepare rehearsal');
  try {
    await semanticRelease({ ...options, dryRun: false, plugins: [analyzer, notes, changelog, npm, {
      prepare(_config, context) {
        save(makeDescriptor(work, context));
        throw stop;
      },
    }] }, { cwd: work, env });
    assert.fail('Reference did not stop after prepare');
  } catch (error) {
    assert.equal(error, stop);
  }
}

function main() {
  const root = mkdtempSync(join(tmpdir(), 'chvm-release-plan-'));
  const env = { ...scrubbedEnv(root), GIT_AUTHOR_DATE: '2026-01-02T17:00:00Z',
    GIT_COMMITTER_DATE: '2026-01-02T17:00:00Z' };
  const mirrors = [];
  try {
    mkdirSync(env.HOME);
    const policy = JSON.parse(readFileSync(join(repo, policyPath), 'utf8'));
    requireSupportedPolicy(policy);
    assert.throws(() => requireSupportedPolicy({ ...policy, extends: 'unrehearsed' }));
    assert.throws(() => requireSupportedPolicy({ ...policy, plugins: policy.plugins.slice().reverse() }));
    const manifest = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
    assert.equal(manifest.repository.url.replace(/^git\+/, ''), canonical);
    for (const hook of ['preversion', 'version', 'postversion']) {
      assert.equal(manifest.scripts?.[hook], undefined, 'Unrehearsed version hook: ' + hook);
    }
    manifest.version = '0.1.2';

    const author = join(root, 'author');
    git(['init', '--initial-branch=main', author], root, env);
    git(['config', 'user.name', 'Release Fixture'], author, env);
    git(['config', 'user.email', 'fixture@example.test'], author, env);
    writeFileSync(join(author, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
    writeFileSync(join(author, policyPath), JSON.stringify(policy, null, 2) + '\n');
    writeFileSync(join(author, changelogPath), '# Fixture\n\nPrevious release.\n');
    writeFileSync(join(author, 'README.md'), '# Local release fixture only\n');
    mkdirSync(join(author, 'dist'));
    writeFileSync(join(author, 'dist', 'cli.cjs'), 'console.log("fixture only");\n');
    git(['add', '.'], author, env);
    git(['commit', '-m', 'chore: tagged baseline'], author, env);
    git(['tag', 'v0.1.2'], author, env);
    git(['notes', '--ref=semantic-release-v0.1.2', 'add', '-m', '{"channels":[null]}', 'v0.1.2'], author, env);
    git(['commit', '--allow-empty', '-m', 'test: fixture tests only'], author, env);
    const noReleaseHead = git(['rev-parse', 'HEAD'], author, env);
    git(['commit', '--allow-empty', '-m', 'fix: restore fixture output'], author, env);
    git(['commit', '--allow-empty', '-m', 'feat!: ignored fixture bump', '-m',
      'BREAKING CHANGE: fixture only.\n\n[skip release]'], author, env);
    const releaseHead = git(['rev-parse', 'HEAD'], author, env);
    function snapshot(name, sha) {
      const mirror = join(root, name + '.git');
      git(['clone', '--mirror', '--no-hardlinks', author, mirror], root, env);
      mirrors.push(mirror);
      git(['--git-dir=' + mirror, 'update-ref', 'refs/heads/main', sha], root, env);
      const refs = git(['--git-dir=' + mirror, 'show-ref'], root, env);
      assert.match(refs, /refs\/notes\/semantic-release-v0\.1\.2/);
      return { mirror, refs, sha, files: mirrorFiles(mirror, true) };
    }
    function trial(sample, name, mode, wallDate, pinned = false) {
      const cwd = join(root, name);
      const report = join(root, name + '.json');
      git(['clone', '--no-hardlinks', '--branch', 'main', sample.mirror, cwd], root, env);
      git(['remote', 'set-url', 'origin', canonical], cwd, env);
      symlinkSync(join(repo, 'node_modules'), join(cwd, 'node_modules'), 'dir');
      exec(process.execPath, [script, 'worker', mode, root, sample.mirror, cwd,
        report, wallDate, pinned ? 'yes' : 'no'], root, scrubbedEnv(root, sample.mirror));
      assert.equal(git(['--git-dir=' + sample.mirror, 'show-ref'], root, env), sample.refs);
      assert.deepEqual(mirrorFiles(sample.mirror), sample.files);
      assert.equal(git(['rev-parse', 'HEAD'], cwd, env), sample.sha);
      assert.equal(git(['tag', '--list'], cwd, env), 'v0.1.2');
      return { cwd, descriptor: JSON.parse(readFileSync(report, 'utf8')) };
    }
    const release = snapshot('release', releaseHead);
    const testsOnly = snapshot('tests-only', noReleaseHead);
    const plan = trial(release, 'plan', 'plan', '2026-01-02');
    const reference = trial(release, 'reference', 'reference', '2026-01-02');
    assert.equal(plan.descriptor.version, '0.1.3');
    assert.match(readFileSync(join(plan.cwd, changelogPath), 'utf8'),
      /https:\/\/github\.com\/amirkabiri\/chvm\/(?:compare|commit)\//);
    verifyDescriptor(plan.descriptor, reference.descriptor);
    const noRelease = trial(testsOnly, 'no-release', 'plan', '2026-01-02');
    assert.equal(noRelease.descriptor, false);

    // Fault injection in descriptors only: don't change Git or package state.
    for (const field of ['sourceSha', 'lastTagSha', 'version', 'notesHash', 'policyHash']) {
      assert.throws(() => verifyDescriptor(plan.descriptor, {
        ...reference.descriptor, [field]: 'changed fixture value',
      }), error => error.message.startsWith('Release plan mismatch: ' + field));
    }
    const { notesHash, ...missingNotes } = plan.descriptor;
    assert.throws(() => verifyDescriptor(missingNotes, reference.descriptor), /Incomplete or unknown plan fields/);
    const later = trial(release, 'later', 'reference', '2026-01-03');
    assert.notEqual(plan.descriptor.notesHash, later.descriptor.notesHash);
    assert.throws(() => verifyDescriptor(plan.descriptor, later.descriptor), /changelogHash/);
    const dated = trial(release, 'pinned-plan', 'plan', '2026-01-02', true);
    const datedReference = trial(release, 'pinned-reference', 'reference', '2026-01-03', true);
    verifyDescriptor(dated.descriptor, datedReference.descriptor);

    function pack(cwd) {
      const [entry] = JSON.parse(exec('npm', ['pack', '--offline', '--ignore-scripts', '--json'], cwd, env));
      assert.equal(entry.name, 'chvm');
      assert.equal(entry.version, '0.1.3');
      assert.deepEqual(entry.files.map(file => file.path).sort(),
        ['CHANGELOG.md', 'README.md', 'dist/cli.cjs', 'package.json']);
      return entry.integrity;
    }
    assert.equal(pack(dated.cwd), pack(datedReference.cwd));
    console.log('Offline release plan: canonical GitHub links, sealed Git refs/files unchanged, no new tags.');
    console.log('Release prepare: matching package.json, CHANGELOG.md, and offline fixture tarball integrity.');
    console.log('Fail-closed checks: policy/hook drift, changed semantic inputs, and UTC date drift; no-release skips.');
  } finally {
    for (const mirror of mirrors) unlockMirror(mirror);
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[2] === 'worker') await worker(process.argv.slice(3));
else main();
