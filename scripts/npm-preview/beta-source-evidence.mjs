import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { comparePreviewPolicy, loadPreviewPolicy } from './beta-source-policy.mjs';

const repository = 'amirkabiri/chvm';
const workflow = '.github/workflows/npm-pr-preview.yml';
const markerPath = '.github/npm-preview-build-request.json';
const oid = /^[a-f0-9]{40}$/;
const decimal = /^[1-9][0-9]{0,14}$/;

function integerId(value) {
  return Number.isSafeInteger(value) && value > 0 ? String(value) : '';
}

function markerFromBlob(blob, expectedSha) {
  assert.equal(blob?.sha, expectedSha, 'GitHub returned a different marker blob');
  assert.equal(blob?.encoding, 'base64', 'Expected a base64 Git blob');
  assert.ok(typeof blob.content === 'string' && blob.content.length <= 2048, 'Missing or oversized marker');
  const encoded = blob.content.replace(/[\r\n]/g, '');
  const bytes = Buffer.from(encoded, 'base64');
  assert.equal(bytes.toString('base64'), encoded, 'Malformed marker encoding');
  assert.equal(bytes.length, blob.size, 'Wrong marker size');
  const objectId = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
  assert.equal(objectId, expectedSha, 'Marker bytes do not match the Git object ID');
  const marker = JSON.parse(bytes.toString('utf8'));
  assert.ok(decimal.test(marker?.pr) && oid.test(marker?.head), 'Invalid marker fields');
  assert.equal(typeof marker.pr, 'string');
  assert.equal(typeof marker.head, 'string');
  const canonical = JSON.stringify({ pr: marker.pr, head: marker.head }, null, 2) + '\n';
  assert.ok(bytes.equals(Buffer.from(canonical)), 'Expected the canonical two-field marker');
  return marker;
}

// Developer-only preflight for an exact reviewer-selected source tuple.
// get must be the repo-bound, read-only GitHub API adapter. This verifies run
// metadata, reviewed static policy files and marker bytes, not authorization
// to discover a source or publish. Parent diff, consumer jobs, provenance,
// artifact bytes, current PR identity and authorization are separate gates.
export async function verifyPreviewSourceRun(expected, get) {
  for (const name of ['runId', 'repoId', 'pr']) {
    assert.ok(typeof expected?.[name] === 'string' && decimal.test(expected[name]), 'Expected an exact reviewed ID');
  }
  for (const name of ['policyCommit', 'sourceCommit', 'prHead']) {
    assert.ok(typeof expected?.[name] === 'string' && oid.test(expected[name]), 'Expected a full reviewed commit ID');
  }
  const run = await get('actions/runs/' + expected.runId);
  assert.equal(integerId(run?.id), expected.runId, 'Unexpected run ID');
  for (const candidate of [run.repository, run.head_repository]) {
    assert.equal(integerId(candidate?.id), expected.repoId, 'Different run repository ID');
    assert.equal(candidate?.full_name, repository, 'Unexpected run repository');
  }
  assert.equal(run.path, workflow, 'Unexpected source workflow');
  assert.equal(run.event, 'push', 'Expected an owner-preparation push run');
  assert.equal(run.head_branch, 'main', 'Expected a source run on main');
  assert.equal(run.head_sha, expected.sourceCommit, 'Source run commit does not match');
  assert.equal(run.run_attempt, 1, 'Rerun is not an original source attempt');
  assert.equal(run.status, 'completed', 'Source run not complete');
  assert.equal(run.conclusion, 'success', 'Source run not successful');

  const approved = await loadPreviewPolicy(expected.policyCommit, get);
  const actual = await loadPreviewPolicy(expected.sourceCommit, get);
  const policyDigest = comparePreviewPolicy(approved, actual);
  const commit = await get('git/commits/' + expected.sourceCommit);
  assert.equal(commit?.sha, expected.sourceCommit, 'Unexpected source commit');
  const treeSha = commit?.tree?.sha;
  assert.ok(typeof treeSha === 'string' && oid.test(treeSha), 'Expected an exact source tree ID');
  const tree = await get('git/trees/' + treeSha + '?recursive=1');
  assert.equal(tree?.sha, treeSha, 'Unexpected source tree');
  assert.equal(tree?.truncated, false, 'Incomplete source tree');
  assert.ok(Array.isArray(tree.tree) && tree.tree.length <= 10_000, 'Invalid source tree');
  const markers = tree.tree.filter(entry => entry?.path === markerPath);
  assert.equal(markers.length, 1, 'Expected exactly one preparation marker');
  const [{ mode, type, sha }] = markers;
  assert.ok(mode === '100644' && type === 'blob' && typeof sha === 'string' && oid.test(sha), 'Marker must be an exact regular file');
  const marker = markerFromBlob(await get('git/blobs/' + sha), sha);
  assert.equal(marker.pr, expected.pr, 'Wrong marker PR');
  assert.equal(marker.head, expected.prHead, 'Wrong marker head');
  return Object.freeze({ runId: expected.runId, sourceCommit: expected.sourceCommit, policyDigest, markerBlob: sha });
}
