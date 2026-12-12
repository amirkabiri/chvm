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
