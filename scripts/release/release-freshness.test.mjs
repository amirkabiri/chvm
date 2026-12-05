import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { assertFreshRelease, captureReleaseFreshness, readReleaseRefs } from './release-freshness.mjs';

test('rejects queued candidates superseded by a new main or stable tag', () => {
  const work = mkdtempSync(join(tmpdir(), 'chvm-publisher-freshness-'));
  const env = {
    PATH: process.env.PATH,
    HOME: join(work, 'home'),
    LANG: 'C.UTF-8',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ALLOW_PROTOCOL: 'file',
    GIT_AUTHOR_NAME: 'Release fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.test',
    GIT_COMMITTER_NAME: 'Release fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.test',
    GIT_TERMINAL_PROMPT: '0',
  };
  const git = (cwd, ...args) => execFileSync('git', args, {
    cwd, env, encoding: 'utf8', timeout: 10_000,
  }).trim();
  try {
    mkdirSync(env.HOME);
    const source = join(work, 'source');
    const bare = join(work, 'origin.git');
    git(work, 'init', '-q', '-b', 'main', source);
    git(source, 'commit', '-q', '--allow-empty', '-m', 'previous release');
    const predecessor = git(source, 'rev-parse', 'HEAD');
    git(source, 'tag', '-a', 'v1.7.2', '-m', 'annotated predecessor');
    git(source, 'commit', '-q', '--allow-empty', '-m', 'fix: candidate A');
    const a = git(source, 'rev-parse', 'HEAD');
    git(work, 'clone', '-q', '--bare', '--no-hardlinks', source, bare);
    const set = () => readReleaseRefs(source, bare, env);
    const snapshot = () => git(bare, 'show-ref');
    const candidateA = { sourceSha: a, lastTag: 'v1.7.2', lastTagSha: predecessor, tag: 'v1.7.3' };
    let before = snapshot();
    const planA = captureReleaseFreshness(set(), candidateA);
    assertFreshRelease(set(), candidateA, planA);
    assert.equal(snapshot(), before, 'freshness guard does not modify refs');

    git(source, 'commit', '-q', '--allow-empty', '-m', 'fix: candidate B');
    const b = git(source, 'rev-parse', 'HEAD');
    git(bare, 'fetch', '-q', source, '+refs/heads/main:refs/heads/main');
    before = snapshot();
    assert.throws(() => assertFreshRelease(set(), candidateA, planA), /not the current main/);
    assert.equal(snapshot(), before, 'superseded source guard does not modify refs');

    const candidateB = { ...candidateA, sourceSha: b };
    const planB = captureReleaseFreshness(set(), candidateB);
    assertFreshRelease(set(), candidateB, planB);
    git(bare, 'tag', 'v1.7.4', b);
    before = snapshot();
    assert.throws(() => assertFreshRelease(set(), candidateB, planB), /Release refs changed/);
    assert.equal(snapshot(), before, 'superseded plan guard does not modify refs');

    git(bare, 'tag', 'v1.7.3', b);
    assert.throws(() => assertFreshRelease(set(), candidateB, planB), /Candidate tag already exists/);
    git(bare, 'update-ref', 'refs/tags/v1.7.2', b);
    assert.throws(() => assertFreshRelease(set(), candidateB, planB), /predecessor tag moved/);
    const candidateC = { sourceSha: b, lastTag: 'v1.7.4', lastTagSha: b, tag: 'v1.7.5' };
    before = snapshot();
    assertFreshRelease(set(), candidateC, captureReleaseFreshness(set(), candidateC));
    assert.equal(snapshot(), before, 'fresh replanning guard does not modify refs');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
