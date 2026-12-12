import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// Prototype for read-only preflight. The publisher does not call this.
// Re-review this list if the trusted workflow starts using other local files.
export const previewPolicyFiles = Object.freeze([
  '.github/workflows/npm-pr-preview.yml',
  'scripts/npm-preview/preview.mjs',
  'scripts/npm-preview/preview.test.mjs',
]);

function policyTuple(entries) {
  assert.ok(Array.isArray(entries) && entries.length === previewPolicyFiles.length,
    'Expected the exact preview policy file set');
  const seen = new Map();
  for (const row of entries) {
    assert.ok(row && previewPolicyFiles.includes(row.path) && !seen.has(row.path),
      'Unexpected or repeated preview policy path');
    assert.equal(row.mode, '100644', 'Preview policy must be an ordinary non-executable file');
    assert.equal(row.type, 'blob', 'Expected a regular Git blob for preview policy');
    assert.equal(typeof row.sha, 'string');
    assert.match(row.sha, /^[a-f0-9]{40}$/, 'Expected a full Git blob object ID');
    seen.set(row.path, row.sha);
  }
  return previewPolicyFiles.map(path => [path, '100644', seen.get(path)]);
}

// Both arrays must be read from verified commit trees by the future caller.
// A match is byte-identity evidence only; not GitHub run, PR, or npm admission.
export function comparePreviewPolicy(approvedEntries, sourceEntries) {
  const approved = policyTuple(approvedEntries);
  const source = policyTuple(sourceEntries);
  assert.deepEqual(source, approved, 'Source preview policy differs from reviewed policy');
  return 'sha256:' + createHash('sha256').update(JSON.stringify(approved)).digest('hex');
}

// get is a repo-bound, read-only GitHub API adapter. Do not substitute a
// branch/ref, unverified tree, or data supplied by the preview artifact.
export async function loadPreviewPolicy(commitSha, get) {
  assert.equal(typeof commitSha, 'string');
  assert.match(commitSha, /^[a-f0-9]{40}$/, 'Expected an exact preview source commit');
  const commit = await get('git/commits/' + commitSha);
  assert.equal(commit?.sha, commitSha, 'GitHub returned a different commit');
  const treeSha = commit?.tree?.sha;
  assert.equal(typeof treeSha, 'string');
  assert.match(treeSha, /^[a-f0-9]{40}$/, 'Expected an exact Git tree');
  const reply = await get('git/trees/' + treeSha + '?recursive=1');
  assert.equal(reply?.sha, treeSha, 'GitHub returned a different tree');
  assert.equal(reply?.truncated, false, 'Incomplete Git tree');
  assert.ok(Array.isArray(reply.tree) && reply.tree.length <= 10_000, 'Invalid or oversized Git tree');
  const entries = reply.tree.filter(row => row && previewPolicyFiles.includes(row.path))
    .map(({ path, mode, type, sha }) => ({ path, mode, type, sha }));
  policyTuple(entries);
  return entries;
}
