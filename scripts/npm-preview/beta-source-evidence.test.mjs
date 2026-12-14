import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import AdmZip from 'adm-zip';
import { verifySealedPreviewArtifact } from './beta-artifact-bytes.mjs';
import { identity } from './preview.mjs';
import { previewPolicyFiles } from './beta-source-policy.mjs';
import { verifyPreviewCandidateEvidence, verifyPreviewOwnerEvidence, verifyPreviewSourceRun } from './beta-source-evidence.mjs';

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


const owner = { id: 271828, login: 'OwnerFixture', type: 'User' };
const ownerExpected = { ...expected, ...verifiedArtifact, ownerId: String(owner.id), selfReviewedHead: expected.prHead };
const permissionPath = 'collaborators/ownerfixture/permission';
const reviewsPath = pullPath + '/reviews?per_page=100';

function ownerFixture() {
  const f = candidateFixture();
  const run = f.replies.get(runPath);
  run.repository.owner = { ...owner };
  run.head_repository.owner = { ...owner };
  run.actor = { ...owner };
  run.triggering_actor = { ...owner };
  f.replies.get(pullPath).user = { ...owner };
  f.replies.set(permissionPath, { permission: 'admin', user: { ...owner } });
  f.replies.set(reviewsPath, []);
  return f;
}

test('reports only evidence for an admitted owner-prepared exact-head candidate', async () => {
  const f = ownerFixture();
  const calls = [];
  const result = await verifyPreviewOwnerEvidence(ownerExpected, path => {
    calls.push(path);
    return f.read(path);
  });
  assert.deepEqual(result, {
    ...await verifyPreviewCandidateEvidence(ownerExpected, f.read),
    ownerId: String(owner.id), reviewKind: 'maintainer exact-head acknowledgment',
  });
  assert.equal(calls.filter(path => path === permissionPath).length, 1);
  assert.equal(calls.at(-1), pullPath);
});

for (const [label, change, message] of [
  ['a missing owner pin', { ownerId: undefined }, /reviewed numeric owner ID/],
  ['a missing acknowledgment', { selfReviewedHead: undefined }, /explicit acknowledgment/],
  ['a different acknowledgment', { selfReviewedHead: '0'.repeat(40) }, /explicit acknowledgment/],
]) {
  test('does not request evidence with ' + label, async () => {
    let requests = 0;
    await assert.rejects(verifyPreviewOwnerEvidence({ ...ownerExpected, ...change }, async () => {
      requests++;
    }), message);
    assert.equal(requests, 0);
  });
}

for (const [label, alter, reason] of [
  ['a same-login actor with a different ID', f => f.replies.get(runPath).actor.id++, /not the reviewed owner/],
  ['a different triggering actor', f => f.replies.get(runPath).triggering_actor.id++, /not the reviewed owner/],
  ['changed repository owner', f => f.replies.get(runPath).repository.owner.id++, /not the reviewed owner/],
  ['a bot actor', f => f.replies.get(runPath).actor.type = 'Bot', /must be a GitHub user/],
  ['an invalid permission route login', f => f.replies.get(runPath).actor.login = '../stranger', /valid source actor login/],
  ['permissions downgraded to write', f => f.replies.get(permissionPath).permission = 'write', /not a current repository administrator/],
  ['permission from another account', f => f.replies.get(permissionPath).user.id++, /different GitHub user/],
  ['permission from another login', f => f.replies.get(permissionPath).user.login = 'Other', /different login/],
  ['a differently authored PR', f => f.replies.get(pullPath).user.id++, /authored by that owner/],
  ['a full and possibly truncated review page', f => f.replies.set(reviewsPath, Array(100).fill({})), /Incomplete review evidence/],
  ['an independent change request', f => f.replies.set(reviewsPath, [{
    user: { id: 12 }, author_association: 'MEMBER', state: 'CHANGES_REQUESTED', commit_id: expected.prHead,
  }]), /reviewer still requests changes/],
]) {
  test('owner gate refuses ' + label, async () => {
    const f = ownerFixture();
    alter(f);
    await assert.rejects(verifyPreviewOwnerEvidence(ownerExpected, f.read), reason);
  });
}

test('owner gate refuses a PR head moved during the permission and review reads', async () => {
  const f = ownerFixture();
  let readPulls = 0;
  await assert.rejects(verifyPreviewOwnerEvidence(ownerExpected, async path => {
    const item = await f.read(path);
    if (path === pullPath && ++readPulls === 2) item.head.sha = '0'.repeat(40);
    return item;
  }), /Reviewed PR head changed/);
});

test('owner gate refuses a rerun during current permission lookup', async () => {
  const f = ownerFixture();
  await assert.rejects(verifyPreviewOwnerEvidence(ownerExpected, async path => {
    if (path === permissionPath) f.replies.get(runPath).run_attempt += 1;
    return f.read(path);
  }), /rerun during owner check/);
});


const byteIdentity = identity({ pr: expected.pr, head: expected.prHead, main: expected.sourceCommit, run: expected.runId });
const byteDigest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const byteIntegrity = bytes => 'sha512-' + createHash('sha512').update(bytes).digest('base64');

function inertTar(cli = 'console.log("inert fixture")', withExtraMember = false) {
  const members = {
    'package.json': JSON.stringify({
      name: byteIdentity.name, version: byteIdentity.version, bin: { chvm: 'dist/cli.cjs' },
      repository: { url: 'https://github.com/amirkabiri/chvm.git' },
    }),
    'dist/cli.cjs': cli, 'README.md': 'inert', 'CHANGELOG.md': 'inert', LICENSE: 'inert',
    ...(withExtraMember ? { 'unexpected.txt': 'inert extra tar member' } : {}),
  };
  const parts = [];
  for (const [name, content] of Object.entries(members)) {
    const header = Buffer.alloc(512);
    const bytes = Buffer.from(content);
    header.write('package/' + name, 0, 'ascii');
    header.write(bytes.length.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
    header.fill(32, 148, 156);
    header.write('0', 156, 'ascii');
    header.write('ustar\0', 257, 'ascii');
    const checksum = header.reduce((sum, value) => sum + value, 0).toString(8).padStart(6, '0');
    header.write(checksum + '\0 ', 148, 'ascii');
    parts.push(header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  return gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)]));
}

function bytesFixture({ tarball = inertTar(), integrity = byteIntegrity(tarball), descriptor, options = {} } = {}) {
  const zip = new AdmZip();
  for (const [name, bytes] of [
    ['preview.json', descriptor ?? Buffer.from(JSON.stringify({ ...byteIdentity, integrity }, null, 2) + '\n')],
    ['preview.tgz', tarball],
    ...(options.extra ? [['other.txt', Buffer.from('seal only')]] : []),
  ]) {
    zip.addFile(name, bytes);
    const member = zip.getEntry(name);
    if (!options.compressed) member.header.method = 0;
    if (options.link && name === 'preview.tgz') member.attr = 0o120777 * 0x10000;
  }
  const bytes = zip.toBuffer();
  const reviewed = { ...expected, ...verifiedArtifact, integrity, artifactDigest: byteDigest(bytes) };
  return { reviewed, bytes, tarball };
}

function proveBytes(f, candidate = f.reviewed) {
  return verifySealedPreviewArtifact(f.reviewed, candidate, f.bytes);
}

test('confirms both byte digests, canonical reviewed metadata and safe npm tar members', () => {
  const f = bytesFixture();
  const value = proveBytes(f);
  assert.deepEqual(value.id, byteIdentity);
  assert.equal(value.artifactDigest, f.reviewed.artifactDigest);
  assert.equal(value.integrity, f.reviewed.integrity);
  assert.deepEqual(value.tarball, f.tarball);
});

test('rejects outer ZIP drift or a different verified artifact identity', () => {
  const f = bytesFixture();
  assert.throws(() => proveBytes(f, { ...f.reviewed, artifactId: '2' }), /artifact ID/);
  assert.throws(() => proveBytes(f, { ...f.reviewed, sourceCommit: 'a'.repeat(40) }), /artifact source/);
  f.bytes[35] ^= 1;
  assert.throws(() => proveBytes(f), /ZIP bytes do not match/);
});

test('rejects a self-consistent ZIP with a wrong descriptor, tar SRI or npm layout', () => {
  const good = bytesFixture();
  assert.throws(() => proveBytes(bytesFixture({ descriptor: Buffer.from('{}\n') })), /descriptor bytes/);
  assert.throws(() => proveBytes(bytesFixture({
    integrity: good.reviewed.integrity, tarball: inertTar('different inert CLI'),
  })), /tarball bytes/);
  assert.throws(() => proveBytes(bytesFixture({ tarball: gzipSync(Buffer.alloc(1024)) })), /Missing preview package member/);
});

test('refuses an extra regular npm tar member despite matching ZIP digest and tar SRI', () => {
  const tarball = inertTar(undefined, true);
  const f = bytesFixture({ tarball });

  assert.throws(() => proveBytes(f), /Unexpected or duplicate tar member/);
});

test('refuses extra members, links, compressed entries and oversized descriptors', () => {
  assert.throws(() => proveBytes(bytesFixture({ options: { extra: true } })), /member count/);
  assert.throws(() => proveBytes(bytesFixture({ options: { link: true } })), /non-regular ZIP member/);
  assert.throws(() => proveBytes(bytesFixture({ options: { compressed: true } })), /bounded stored ZIP member/);
  assert.throws(() => proveBytes(bytesFixture({ descriptor: Buffer.alloc(2049) })), /bounded stored ZIP member/);
});

test('refuses local identity disagreement even if a new ZIP hash is supplied', () => {
  const f = bytesFixture();
  f.bytes[30] = 'x'.charCodeAt(0);
  f.reviewed.artifactDigest = byteDigest(f.bytes);
  assert.throws(() => proveBytes(f), /name or bounds disagree/);
});
