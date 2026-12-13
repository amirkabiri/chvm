import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { previewPolicyFiles } from './beta-source-policy.mjs';
import { verifyPreviewCandidateEvidence, verifyPreviewSourceRun } from './beta-source-evidence.mjs';

const expected = {
  runId: '49028670214', repoId: '1066720789', pr: '369',
  policyCommit: 'a'.repeat(40), sourceCommit: 'b'.repeat(40), prHead: 'c'.repeat(40),
};
const approvedTree = 'd'.repeat(40);
const sourceTree = 'e'.repeat(40);
const parentSha = 'f'.repeat(40);
const parentTree = '8'.repeat(40);
const markerPath = '.github/npm-preview-build-request.json';
const runPath = 'actions/runs/' + expected.runId;
const treePath = sha => 'git/trees/' + sha + '?recursive=1';
const marked = (pr = expected.pr, head = expected.prHead) => JSON.stringify({ pr, head }, null, 2) + '\n';

function fixture(raw = marked()) {
  const blob = Buffer.from(raw);
  const markerSha = createHash('sha1').update('blob ' + blob.length + '\0').update(blob).digest('hex');
  const row = (path, sha) => ({ path, sha, mode: '100644', type: 'blob' });
  const identity = { id: Number(expected.repoId), full_name: 'amirkabiri/chvm' };
  const policy = previewPolicyFiles.map((path, n) => row(path, String(n + 1).repeat(40)));
  const replies = new Map([
    [runPath, {
      id: Number(expected.runId), repository: { ...identity }, head_repository: { ...identity },
      event: 'push', head_branch: 'main', head_sha: expected.sourceCommit, run_attempt: 1,
      status: 'completed', conclusion: 'success', path: '.github/workflows/npm-pr-preview.yml',
    }],
    ['git/commits/' + expected.policyCommit, { sha: expected.policyCommit, tree: { sha: approvedTree } }],
    ['git/commits/' + expected.sourceCommit, {
      sha: expected.sourceCommit, tree: { sha: sourceTree }, parents: [{ sha: parentSha }],
    }],
    ['git/commits/' + parentSha, { sha: parentSha, tree: { sha: parentTree } }],
    [treePath(approvedTree), { sha: approvedTree, truncated: false, tree: structuredClone(policy) }],
    [treePath(sourceTree), { sha: sourceTree, truncated: false, tree: [
      ...policy, { path: '.github', type: 'tree', mode: '040000', sha: '4'.repeat(40) },
      row('README.md', '5'.repeat(40)), row(markerPath, markerSha),
    ] }],
    [treePath(parentTree), { sha: parentTree, truncated: false, tree: [
      ...structuredClone(policy), { path: '.github', type: 'tree', mode: '040000', sha: '6'.repeat(40) },
      row('README.md', '5'.repeat(40)), row(markerPath, '7'.repeat(40)),
    ] }],
    ['git/blobs/' + markerSha, { sha: markerSha, size: blob.length, encoding: 'base64', content: blob.toString('base64') }],
  ]);
  return {
    replies, markerSha,
    read: async path => {
      assert.ok(replies.has(path), 'Unexpected read: ' + path);
      return structuredClone(replies.get(path));
    },
  };
}

test('returns read-only evidence for the exact run and canonical marker', async () => {
  const f = fixture();
  const result = await verifyPreviewSourceRun(expected, f.read);
  assert.equal(result.runId, expected.runId);
  assert.equal(result.sourceCommit, expected.sourceCommit);
  assert.equal(result.markerBlob, f.markerSha);
  assert.match(result.policyDigest, /^sha256:[a-f0-9]{64}$/);
});

for (const [field, changed, reason] of [
  ['id', 1, /Unexpected run ID/],
  ['run_attempt', 2, /original source attempt/],
  ['event', 'workflow_dispatch', /push run/],
  ['head_branch', 'feature', /on main/],
  ['head_sha', '9'.repeat(40), /commit does not match/],
  ['status', 'in_progress', /not complete/],
  ['conclusion', 'cancelled', /not successful/],
  ['head_repository', { id: 1, full_name: 'someone/chvm' }, /repository ID/],
  ['path', '.github/workflows/different.yml', /source workflow/],
]) {
  test('rejects changed run ' + field, async () => {
    const f = fixture();
    f.replies.get(runPath)[field] = changed;
    await assert.rejects(verifyPreviewSourceRun(expected, f.read), reason);
  });
}

test('rejects changed static policy, complete-but-duplicated markers, or substituted blob bytes', async () => {
  const a = fixture();
  a.replies.get(treePath(sourceTree)).tree[0].sha = '0'.repeat(40);
  await assert.rejects(verifyPreviewSourceRun(expected, a.read), /differs from reviewed policy/);
  const b = fixture();
  const rows = b.replies.get(treePath(sourceTree)).tree;
  rows.push({ ...rows.at(-1) });
  await assert.rejects(verifyPreviewSourceRun(expected, b.read), /duplicated tree path/);
  const c = fixture();
  const bytes = c.replies.get('git/blobs/' + c.markerSha);
  bytes.content = Buffer.from(marked('368')).toString('base64');
  await assert.rejects(verifyPreviewSourceRun(expected, c.read), /bytes do not match/);
});

test('rejects mismatched PR/head and noncanonical edited markers', async () => {
  for (const [raw, reason] of [
    [marked('368'), /Wrong marker PR/],
    [marked(expected.pr, '9'.repeat(40)), /Wrong marker head/],
    [marked().replace('{', '{ "other": true,'), /canonical two-field/],
    [marked().replace('{', '{ "pr": "111",'), /canonical two-field/],
  ]) {
    const f = fixture(raw);
    await assert.rejects(verifyPreviewSourceRun(expected, f.read), reason);
  }
});

test('accepts adding the marker to a previously reviewed parent', async () => {
  const f = fixture();
  const before = f.replies.get(treePath(parentTree));
  before.tree = before.tree.filter(row => row.path !== markerPath);
  const evidence = await verifyPreviewSourceRun(expected, f.read);
  assert.equal(evidence.markerBlob, f.markerSha);
});

test('rejects a second parent, a detached parent identity, and truncated Git trees', async () => {
  const a = fixture();
  a.replies.get('git/commits/' + expected.sourceCommit).parents.push({ sha: '6'.repeat(40) });
  await assert.rejects(verifyPreviewSourceRun(expected, a.read), /exactly one Git parent/);
  const b = fixture();
  b.replies.get('git/commits/' + parentSha).sha = '6'.repeat(40);
  await assert.rejects(verifyPreviewSourceRun(expected, b.read), /Unexpected commit identity/);
  const c = fixture();
  c.replies.get(treePath(parentTree)).truncated = true;
  await assert.rejects(verifyPreviewSourceRun(expected, c.read), /Incomplete Git tree/);
});

test('rejects unrelated changes, including unrelated directory entries', async () => {
  const a = fixture();
  a.replies.get(treePath(sourceTree)).tree.find(row => row.path === 'README.md').mode = '100755';
  await assert.rejects(verifyPreviewSourceRun(expected, a.read), /path other than the marker/);
  const b = fixture();
  b.replies.get(treePath(sourceTree)).tree.push({ path: '.github/extra', type: 'tree', mode: '040000', sha: '9'.repeat(40) });
  await assert.rejects(verifyPreviewSourceRun(expected, b.read), /path other than the marker/);
  const c = fixture();
  c.replies.get(treePath(sourceTree)).tree.pop();
  await assert.rejects(verifyPreviewSourceRun(expected, c.read), /exact regular file/);
  const d = fixture();
  d.replies.get(treePath(parentTree)).tree.find(row => row.path === markerPath).sha = d.markerSha;
  await assert.rejects(verifyPreviewSourceRun(expected, d.read), /must change the marker/);
});

const verifiedArtifact = { artifactId: '16639478091', artifactDigest: 'sha256:' + '1'.repeat(64) };
const jobsPath = runPath + '/jobs?per_page=100';
const artifactsPath = runPath + '/artifacts?per_page=100';
const pullPath = 'pulls/' + expected.pr;

function candidateFixture() {
  const f = fixture();
  const jobs = [
    'Verify the reviewed exact PR head', 'Build the reviewed PR in an unprivileged job',
    'Seal the same-run package in a trusted read-only job', 'Consume exact package on macos-latest',
    'Consume exact package on ubuntu-24.04', 'Consume exact package on windows-2025',
    'Verify the npm staging handoff without npm credentials', 'Protected npm staging',
  ].map((name, n) => ({
    id: n + 10, name, run_attempt: 1, run_id: Number(expected.runId), status: 'completed',
    head_sha: expected.sourceCommit, conclusion: n === 7 ? 'skipped' : 'success',
  }));
  const artifact = {
    id: Number(verifiedArtifact.artifactId), name: 'verified-downloadable-pr-preview',
    expired: false, digest: verifiedArtifact.artifactDigest, workflow_run: {
      id: Number(expected.runId), repository_id: Number(expected.repoId),
      head_repository_id: Number(expected.repoId), head_branch: 'main', head_sha: expected.sourceCommit,
    },
  };
  const repo = { id: Number(expected.repoId), full_name: 'amirkabiri/chvm' };
  f.replies.set(jobsPath, { total_count: jobs.length, jobs });
  f.replies.set(artifactsPath, { total_count: 1, artifacts: [artifact] });
  f.replies.set(pullPath, {
    number: Number(expected.pr), state: 'open', draft: false,
    head: { repo, sha: expected.prHead }, base: { repo: { ...repo }, ref: 'main' },
  });
  return f;
}

test('binds exact artifact metadata to its run and rechecks the live PR last', async () => {
  const f = candidateFixture();
  const calls = [];
  const value = await verifyPreviewCandidateEvidence({ ...expected, ...verifiedArtifact }, async path => {
    calls.push(path);
    return f.read(path);
  });
  assert.equal(value.artifactId, verifiedArtifact.artifactId);
  assert.equal(value.artifactDigest, verifiedArtifact.artifactDigest);
  assert.equal(value.sourceCommit, expected.sourceCommit);
  assert.equal(calls.at(-1), pullPath);
  assert.equal(calls.filter(path => path === runPath).length, 2);
});

for (const [label, alter, reason] of [
  ['partial job list', f => { f.replies.get(jobsPath).total_count += 1; }, /Incomplete jobs collection/],
  ['failed consumer', f => { f.replies.get(jobsPath).jobs[3].conclusion = 'failure'; }, /Unexpected source job result/],
  ['job from different attempt', f => { f.replies.get(jobsPath).jobs[3].run_attempt = 2; }, /different run attempt/],
  ['duplicate consumer', f => {
    const reply = f.replies.get(jobsPath);
    reply.jobs.push({ ...reply.jobs[3], id: 99 });
    reply.total_count += 1;
  }, /Missing unique source job/],
  ['staging not skipped', f => { f.replies.get(jobsPath).jobs.at(-1).conclusion = 'success'; }, /Unexpected source job result/],
  ['unverified input', f => { f.replies.get(artifactsPath).artifacts[0].name = 'unverified-pr-preview-input'; }, /one verified downloadable/],
  ['artifact digest changed', f => { f.replies.get(artifactsPath).artifacts[0].digest = 'sha256:' + '2'.repeat(64); }, /digest changed/],
  ['artifact expired', f => { f.replies.get(artifactsPath).artifacts[0].expired = true; }, /has expired/],
  ['artifact from a different run', f => { f.replies.get(artifactsPath).artifacts[0].workflow_run.id = 2; }, /belongs to a different run/],
  ['moved PR head', f => { f.replies.get(pullPath).head.sha = '9'.repeat(40); }, /Reviewed PR head changed/],
  ['draft PR', f => { f.replies.get(pullPath).draft = true; }, /Expected values to be strictly equal/],
]) {
  test('rejects ' + label, async () => {
    const f = candidateFixture();
    alter(f);
    await assert.rejects(verifyPreviewCandidateEvidence({ ...expected, ...verifiedArtifact }, f.read), reason);
  });
}

test('rejects a rerun that begins while evidence is read', async () => {
  const f = candidateFixture();
  let loads = 0;
  const read = async path => {
    const reply = await f.read(path);
    if (path === runPath && ++loads === 2) reply.run_attempt += 1;
    return reply;
  };
  await assert.rejects(verifyPreviewCandidateEvidence({ ...expected, ...verifiedArtifact }, read),
    /rerun during verification/);
});
