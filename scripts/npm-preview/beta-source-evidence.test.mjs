import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { previewPolicyFiles } from './beta-source-policy.mjs';
import { verifyPreviewSourceRun } from './beta-source-evidence.mjs';

const expected = {
  runId: '49028670214', repoId: '1066720789', pr: '369',
  policyCommit: 'a'.repeat(40), sourceCommit: 'b'.repeat(40), prHead: 'c'.repeat(40),
};
const approvedTree = 'd'.repeat(40);
const sourceTree = 'e'.repeat(40);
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
    ['git/commits/' + expected.sourceCommit, { sha: expected.sourceCommit, tree: { sha: sourceTree } }],
    [treePath(approvedTree), { sha: approvedTree, truncated: false, tree: structuredClone(policy) }],
    [treePath(sourceTree), { sha: sourceTree, truncated: false, tree: [...policy, row(markerPath, markerSha)] }],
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
  await assert.rejects(verifyPreviewSourceRun(expected, b.read), /exactly one preparation marker/);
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
