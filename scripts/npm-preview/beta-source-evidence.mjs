import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { comparePreviewPolicy, loadPreviewPolicy } from './beta-source-policy.mjs';
import { verifyActiveHead } from './beta-request.mjs';
import { verifyReview } from './preview.mjs';

const repository = 'amirkabiri/chvm';
const workflow = '.github/workflows/npm-pr-preview.yml';
const markerPath = '.github/npm-preview-build-request.json';
const oid = /^[a-f0-9]{40}$/;
const decimal = /^[1-9][0-9]{0,14}$/;

function integerId(value) {
  return Number.isSafeInteger(value) && value > 0 ? String(value) : '';
}

async function exactCommitTree(commit, expectedSha, get) {
  assert.equal(commit?.sha, expectedSha, 'Unexpected commit identity');
  const treeSha = commit?.tree?.sha;
  assert.ok(typeof treeSha === 'string' && oid.test(treeSha), 'Expected an exact tree ID');
  const tree = await get('git/trees/' + treeSha + '?recursive=1');
  assert.equal(tree?.sha, treeSha, 'Unexpected tree identity');
  assert.equal(tree?.truncated, false, 'Incomplete Git tree');
  assert.ok(Array.isArray(tree.tree) && tree.tree.length <= 10_000, 'Invalid Git tree');
  const entries = new Map();
  for (const entry of tree.tree) {
    const { path, mode, type, sha } = entry ?? {};
    assert.ok(typeof path === 'string' && path.length <= 4096 &&
      path.split('/').every(part => part && part !== '.' && part !== '..') &&
      !entries.has(path), 'Invalid or duplicated tree path');
    assert.ok(typeof sha === 'string' && oid.test(sha), 'Invalid tree object ID');
    assert.ok((type === 'tree' && mode === '040000') ||
      (type === 'blob' && ['100644', '100755', '120000'].includes(mode)) ||
      (type === 'commit' && mode === '160000'), 'Unexpected tree entry type');
    entries.set(path, { mode, type, sha });
  }
  assert.equal(entries.get('.github')?.type, 'tree', 'Expected the marker parent directory');
  return entries;
}

function markerOnlyDelta(parent, source) {
  // The .github tree ID necessarily changes with the marker; every other
  // descendant and every other tree must retain the exact original identity.
  const marker = source.get(markerPath);
  const previous = parent.get(markerPath);
  assert.ok(marker?.mode === '100644' && marker?.type === 'blob', 'Marker must be an exact regular file');
  assert.ok(!previous || (previous.mode === '100644' && previous.type === 'blob'),
    'Previous marker must be absent or an ordinary file');
  assert.notEqual(marker.sha, previous?.sha, 'Preparation must change the marker');
  const projection = entries => [...entries].filter(([path]) => path !== '.github' && path !== markerPath)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  assert.deepEqual(projection(source), projection(parent), 'Preparation changed a path other than the marker');
  return marker.sha;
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
// to discover a source or publish. Checks the single-parent marker-only diff.
// Consumer jobs, provenance,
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
  const parentSha = commit?.parents?.[0]?.sha;
  assert.ok(Array.isArray(commit?.parents) && commit.parents.length === 1 &&
    typeof parentSha === 'string' && oid.test(parentSha) && parentSha !== expected.sourceCommit,
    'Preparation must have exactly one Git parent');
  const [previous, source] = await Promise.all([
    get('git/commits/' + parentSha).then(parent => exactCommitTree(parent, parentSha, get)),
    exactCommitTree(commit, expected.sourceCommit, get),
  ]);
  const sha = markerOnlyDelta(previous, source);
  const marker = markerFromBlob(await get('git/blobs/' + sha), sha);
  assert.equal(marker.pr, expected.pr, 'Wrong marker PR');
  assert.equal(marker.head, expected.prHead, 'Wrong marker head');
  return Object.freeze({ runId: expected.runId, sourceCommit: expected.sourceCommit, policyDigest, markerBlob: sha });
}

const successfulJobNames = [
  'Verify the reviewed exact PR head',
  'Build the reviewed PR in an unprivileged job',
  'Seal the same-run package in a trusted read-only job',
  'Consume exact package on macos-latest',
  'Consume exact package on ubuntu-24.04',
  'Consume exact package on windows-2025',
  'Verify the npm staging handoff without npm credentials',
];
const stagingJob = 'Protected npm staging';

function verifiedCollection(payload, name) {
  const rows = payload?.[name];
  assert.ok(Array.isArray(rows) && rows.length < 100 && payload.total_count === rows.length,
    'Incomplete ' + name + ' collection');
  const ids = new Set();
  for (const row of rows) {
    const id = integerId(row?.id);
    assert.ok(id && !ids.has(id), 'Invalid or repeated ' + name + ' ID');
    ids.add(id);
  }
  return rows;
}

// Metadata evidence only. This does not fetch tarballs, verify approvals,
// authorize a caller, or establish the contents of any artifact.
export async function verifyPreviewCandidateEvidence(expected, get) {
  assert.ok(typeof expected?.artifactId === 'string' && decimal.test(expected.artifactId),
    'Expected a reviewer-selected artifact ID');
  assert.ok(typeof expected?.artifactDigest === 'string' && /^sha256:[a-f0-9]{64}$/.test(expected.artifactDigest),
    'Expected a reviewer-selected artifact digest');
  const source = await verifyPreviewSourceRun(expected, get);
  const root = 'actions/runs/' + source.runId;
  const [jobReply, artifactReply] = await Promise.all([
    get(root + '/jobs?per_page=100'), get(root + '/artifacts?per_page=100'),
  ]);
  const jobs = verifiedCollection(jobReply, 'jobs');
  for (const job of jobs) {
    assert.equal(integerId(job.run_id), source.runId, 'Job belongs to a different run');
    assert.equal(job.run_attempt, 1, 'Job belongs to a different run attempt');
    assert.equal(job.head_sha, source.sourceCommit, 'Job belongs to a different source commit');
  }
  for (const name of [...successfulJobNames, stagingJob]) {
    const matches = jobs.filter(job => job.name === name);
    assert.equal(matches.length, 1, 'Missing unique source job: ' + name);
    assert.equal(matches[0].status, 'completed', 'Source job is incomplete: ' + name);
    assert.equal(matches[0].conclusion, name === stagingJob ? 'skipped' : 'success',
      'Unexpected source job result: ' + name);
  }
  const candidates = verifiedCollection(artifactReply, 'artifacts')
    .filter(artifact => artifact.name === 'verified-downloadable-pr-preview');
  assert.equal(candidates.length, 1, 'Expected one verified downloadable preview');
  const [artifact] = candidates;
  assert.equal(integerId(artifact.id), expected.artifactId, 'Verified artifact ID changed');
  assert.equal(artifact.digest, expected.artifactDigest, 'Verified artifact digest changed');
  assert.equal(artifact.expired, false, 'Verified artifact has expired');
  const origin = artifact.workflow_run;
  assert.equal(integerId(origin?.id), source.runId, 'Artifact belongs to a different run');
  assert.equal(integerId(origin.repository_id), expected.repoId, 'Artifact repository ID changed');
  assert.equal(integerId(origin.head_repository_id), expected.repoId, 'Artifact head repository ID changed');
  assert.equal(origin.head_branch, 'main', 'Artifact is not from main');
  assert.equal(origin.head_sha, source.sourceCommit, 'Artifact belongs to a different source commit');

  const [currentRun, pull] = await Promise.all([get(root), get('pulls/' + expected.pr)]);
  assert.equal(integerId(currentRun?.id), source.runId, 'Source run identity changed');
  assert.equal(currentRun.head_sha, source.sourceCommit, 'Source run commit changed');
  assert.equal(currentRun.run_attempt, 1, 'Source run was rerun during verification');
  assert.equal(currentRun.status, 'completed', 'Source run is no longer complete');
  assert.equal(currentRun.conclusion, 'success', 'Source run is no longer successful');
  verifyActiveHead({ pr: expected.pr, head: expected.prHead, repoId: expected.repoId }, pull);
  return Object.freeze({ ...source, artifactId: expected.artifactId, artifactDigest: expected.artifactDigest });
}


const githubLogin = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;

function ownerRunIdentity(run, expected) {
  assert.equal(integerId(run?.id), expected.runId, 'Source run identity changed');
  assert.equal(run.path, workflow, 'Source workflow changed during owner check');
  assert.equal(run.event, 'push', 'Owner check requires a push run');
  assert.equal(run.head_branch, 'main', 'Owner check requires main');
  assert.equal(run.head_sha, expected.sourceCommit, 'Source run commit changed during owner check');
  assert.equal(run.run_attempt, 1, 'Source run was rerun during owner check');
  assert.equal(run.status, 'completed', 'Source run incomplete during owner check');
  assert.equal(run.conclusion, 'success', 'Source run unsuccessful during owner check');
  const login = run.actor?.login;
  assert.ok(typeof login === 'string' && githubLogin.test(login), 'No valid source actor login');
  for (const source of [run.repository, run.head_repository]) {
    assert.equal(integerId(source?.id), expected.repoId, 'Repository identity changed during owner check');
    assert.equal(source?.full_name, repository, 'Repository name changed during owner check');
  }
  for (const identity of [run.repository?.owner, run.head_repository?.owner, run.actor, run.triggering_actor]) {
    assert.equal(integerId(identity?.id), expected.ownerId, 'Source actor or owner ID is not the reviewed owner');
    assert.equal(identity.type, 'User', 'Reviewed owner must be a GitHub user');
    assert.equal(identity.login?.toLowerCase(), login.toLowerCase(), 'Source actor or owner login disagrees');
  }
  return login.toLowerCase();
}

// Additional read-only evidence for the narrower owner-authored source lane.
// The independently selected numeric owner ID and exact-head acknowledgment
// are trusted caller inputs, never derived from the marker or the run.
// A positive result is not a publication request, authenticated adapter,
// artifact-byte verification, or an atomic permission snapshot.
export async function verifyPreviewOwnerEvidence(expected, get) {
  assert.ok(typeof expected?.ownerId === 'string' && decimal.test(expected.ownerId),
    'Expected an independently reviewed numeric owner ID');
  assert.ok(typeof expected.selfReviewedHead === 'string' && oid.test(expected.selfReviewedHead) &&
    expected.selfReviewedHead === expected.prHead, 'Expected an explicit acknowledgment of the exact PR head');
  const candidate = await verifyPreviewCandidateEvidence(expected, get);
  const runPath = 'actions/runs/' + candidate.runId;
  const actor = ownerRunIdentity(await get(runPath), expected);
  const permission = await get('collaborators/' + actor + '/permission');
  assert.equal(permission?.permission, 'admin', 'Source actor is not a current repository administrator');
  assert.equal(integerId(permission.user?.id), expected.ownerId, 'Administrator evidence is for a different GitHub user');
  assert.equal(permission.user?.type, 'User', 'Administrator evidence must identify a GitHub user');
  assert.equal(permission.user?.login?.toLowerCase(), actor, 'Administrator evidence belongs to a different login');
  const reviews = await get('pulls/' + expected.pr + '/reviews?per_page=100');
  assert.ok(Array.isArray(reviews) && reviews.length < 100, 'Incomplete review evidence');
  assert.equal(ownerRunIdentity(await get(runPath), expected), actor, 'Source actor changed during owner check');
  const pull = await get('pulls/' + expected.pr);
  verifyActiveHead({ pr: expected.pr, head: expected.prHead, repoId: expected.repoId }, pull);
  assert.equal(integerId(pull.user?.id), expected.ownerId, 'Owner source lane requires a PR authored by that owner');
  assert.equal(pull.user?.type, 'User', 'Owner-authored PR must identify a GitHub user');
  assert.equal(pull.user?.login?.toLowerCase(), actor, 'Owner-authored PR login disagrees');
  const reviewKind = verifyReview({ pr: expected.pr, head: expected.prHead }, pull, reviews, {
    actor, actorId: expected.ownerId, acknowledgment: expected.selfReviewedHead, collaborator: permission,
  });
  return Object.freeze({ ...candidate, ownerId: expected.ownerId, reviewKind });
}
