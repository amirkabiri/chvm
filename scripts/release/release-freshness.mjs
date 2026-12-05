import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const sha = /^[0-9a-f]{40}$/;
const stableTag = /^v\d+\.\d+\.\d+$/;
const tagRef = /^refs\/tags\/v\d+\.\d+\.\d+(?:\^\{\})?$/;

export function readReleaseRefs(cwd, remote, env = process.env) {
  const text = execFileSync('git', ['ls-remote', '--exit-code', '--', remote,
    'refs/heads/main', 'refs/tags/v*'], {
    cwd, env, encoding: 'utf8', timeout: 20_000, maxBuffer: 1024 * 1024,
  });
  const refs = new Map();
  for (const line of text.trimEnd().split('\n')) {
    const [value, name, extra] = line.split('\t');
    assert.match(value, sha, 'Invalid remote ref SHA');
    assert.equal(extra, undefined);
    assert.ok(!refs.has(name), 'Duplicate remote ref');
    refs.set(name, value);
  }
  assert.ok(refs.has('refs/heads/main'), 'Remote main ref is missing');
  return refs;
}

function tagDigest(refs) {
  const lines = [...refs.entries()].filter(([name]) => tagRef.test(name))
    .map(([name, value]) => name + '\t' + value).sort();
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}

function describe(refs, candidate) {
  assert.match(candidate.sourceSha, sha, 'Candidate source SHA is invalid');
  assert.match(candidate.lastTagSha, sha, 'Candidate predecessor SHA is invalid');
  assert.match(candidate.lastTag, stableTag, 'Candidate predecessor must be a stable tag');
  assert.match(candidate.tag, stableTag, 'Candidate tag must be stable');
  assert.notEqual(candidate.tag, candidate.lastTag);
  assert.equal(refs.get('refs/heads/main'), candidate.sourceSha, 'Candidate is not the current main commit');
  const predecessor = 'refs/tags/' + candidate.lastTag;
  assert.ok(refs.has(predecessor), 'Candidate predecessor tag is missing');
  const predecessorSha = refs.get(predecessor + '^{}') ?? refs.get(predecessor);
  assert.equal(predecessorSha, candidate.lastTagSha, 'Candidate predecessor tag moved');
  assert.ok(!refs.has('refs/tags/' + candidate.tag), 'Candidate tag already exists');
  return {
    schemaVersion: 1,
    sourceSha: candidate.sourceSha,
    lastTag: candidate.lastTag,
    lastTagSha: candidate.lastTagSha,
    tag: candidate.tag,
    stableTagsHash: tagDigest(refs),
  };
}

// Snapshot when the archived candidate is planned; re-read after the writer
// acquires its concurrency group. This is not an atomic Git ref reservation.
export function captureReleaseFreshness(refs, candidate) {
  return describe(refs, candidate);
}

export function assertFreshRelease(refs, candidate, recorded) {
  assert.deepEqual(describe(refs, candidate), recorded, 'Release refs changed while the candidate was waiting');
}
