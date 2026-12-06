import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { acceptPreparedCandidate } from './accept-prepared-candidate.mjs';
import { assertFreshRelease, readReleaseRefs } from './release-freshness.mjs';

const json = path => JSON.parse(readFileSync(path, 'utf8'));

export function pinNotesDate(notes, cwd, env) {
  assert.equal(notes[0], '@semantic-release/release-notes-generator');
  const stamp = execFileSync('git', ['show', '-s', '--format=%cI', 'HEAD'], {
    cwd, env, encoding: 'utf8', timeout: 10_000,
  }).trim();
  const date = new Date(stamp).toISOString().slice(0, 10);
  return [notes[0], {
    ...notes[1],
    writerOpts: { ...notes[1].writerOpts, finalizeContext: context => ({ ...context, date }) },
  }];
}

export function readStagedRelease({ cwd, env, remote = 'origin' }) {
  const { CHVM_STAGED_DIRECTORY: directory, CHVM_STAGED_INTEGRITY: integrity,
    CHVM_STAGED_VERSION: version, CHVM_STAGED_SOURCE: source } = env;
  assert.ok(typeof directory === 'string' && isAbsolute(directory), 'A same-run artifact directory is required');
  assert.match(integrity ?? '', /^sha512-[A-Za-z0-9+/]{86}==$/);
  assert.match(version ?? '', /^\d+\.\d+\.\d+$/);
  assert.match(source ?? '', /^[0-9a-f]{40}$/);
  const head = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd, env, encoding: 'utf8', timeout: 10_000,
  }).trim();
  assert.equal(head, source, 'Writer checkout differs from staged source');
  const descriptor = json(join(directory, 'descriptor.json'));
  assert.equal(descriptor.sourceSha, source, 'Staged descriptor source differs from the workflow source');
  assert.equal(descriptor.integrity, integrity, 'Staged descriptor SRI differs from the matrix SRI');
  assert.equal(descriptor.version, version, 'Staged descriptor version differs from the matrix version');
  assert.deepEqual(json(join(directory, 'plan-outcome.json')), {
    schemaVersion: 1, kind: 'candidate', sourceSha: source,
  });
  assertFreshRelease(readReleaseRefs(cwd, remote, env), descriptor,
    json(join(directory, 'release-freshness.json')));
  return { version, integrity, descriptor, path: join(directory, 'release-candidate.tgz') };
}

export function prepareStagedRelease({ cwd, env, lastRelease, nextRelease, remote }) {
  const staged = readStagedRelease({ cwd, env, remote });
  const assets = acceptPreparedCandidate({
    cwd, lastRelease, nextRelease, descriptor: staged.descriptor,
    expectedIntegrity: staged.integrity, tarball: staged.path,
  });
  return { ...staged, assets };
}
