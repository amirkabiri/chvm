import assert from 'node:assert/strict';
import { comparePreviewPolicy, loadPreviewPolicy, previewPolicyFiles } from './beta-source-policy.mjs';
import { test } from 'node:test';
import { npmArgs, verifySource, verifyNpmReceipt, reconciliationReceipt, npmFailureCode, npmFailureCategory, readPublishRequest } from './beta-publish.mjs';
const tag = 'pr-290-g' + 'a'.repeat(40);
test('direct publish uses only an explicit exact preview tag and never runs scripts', () => {
  const args = npmArgs('/tool/npm-cli.js', '/scratch/sealed.tgz', tag, '/config', '/global', false);
  assert.deepEqual(args.slice(1, 6), ['publish','/scratch/sealed.tgz','--tag',tag,'--ignore-scripts']);
  assert.ok(!args.includes('--dry-run'));
  for (const invalid of ['latest', 'next', 'pr-290', '--tag=latest', tag + '\n'])
    assert.throws(() => npmArgs('/tool/npm-cli.js', '/archive', invalid, '/config', '/global', false));
});
test('the read-only writer rehearsal explicitly passes dry-run and offline', () => {
  assert.deepEqual(npmArgs('/tool/npm-cli.js', '/archive', tag, '/config', '/global', true).slice(-2), ['--dry-run','--offline']);
});

test('accepts only the reviewed successful artifact run and refuses ambiguous evidence', () => {
  const head = 'a'.repeat(40), source = '3333', repoId = '100';
  const request = { head, source, repoId, pr: '290' };
  const run = { id: 3333, workflow_id: 447734246, event: 'workflow_dispatch',
    head_branch: 'main', head_sha: '5817e33f4488d960cdce053eaee6e597b6d5f48b',
    repository: { id: 100 }, path: '.github/workflows/npm-pr-preview.yml',
    display_title: 'npm PR preview #290 ' + head + ' artifact',
    status: 'completed', conclusion: 'success', run_attempt: 1 };
  const jobs = ['Verify the reviewed exact PR head', 'Build the reviewed PR in an unprivileged job',
    'Seal the same-run package in a trusted read-only job', 'Consume exact package on ubuntu-24.04',
    'Consume exact package on macos-15', 'Consume exact package on windows-2025',
    'Verify the npm staging handoff without npm credentials'].map(name => ({ name, conclusion: 'success' }));
  jobs.push({ name: 'Protected npm staging', conclusion: 'skipped' });
  const descriptor = { id: 4567, name: 'verified-downloadable-pr-preview', expired: false, digest: 'sha256:' + 'b'.repeat(64) };
  assert.equal(verifySource(request, run, jobs, [descriptor]), '4567');
  // A matching title and green run do not authorize another workflow revision.
  assert.throws(() => verifySource(request, { ...run, head_sha: 'e'.repeat(40) }, jobs, [descriptor]),
    /Source workflow revision is not yet admitted/);
  for (const change of [
    { workflow_id: run.workflow_id + 1 },
    { head_branch: 'unreviewed' },
    { repository: { id: 101 } },
    { path: '.github/workflows/another-preview.yml' },
    { status: 'in_progress' },
  ]) assert.throws(() => verifySource(request, { ...run, ...change }, jobs, [descriptor]));
  const consumer = jobs.find(job => job.name === 'Consume exact package on ubuntu-24.04');
  assert.ok(consumer);
  assert.throws(() => verifySource(request, run, [...jobs, { ...consumer }], [descriptor]),
    /Missing unique source check/);
  for (const conclusion of ['failure', 'skipped', 'cancelled']) {
    assert.throws(() => verifySource(request, run, jobs.map(job => job === consumer
      ? { ...job, conclusion } : job), [descriptor]));
  }
  assert.throws(() => verifySource(request, run, jobs, [{ ...descriptor, expired: true }]));
  assert.throws(() => verifySource(request, run, jobs, [{ ...descriptor, digest: null }]));

  assert.throws(() => verifySource(request, { ...run, run_attempt: 2 }, jobs, [descriptor]));
  assert.throws(() => verifySource(request, run, jobs.slice(1), [descriptor]));
  assert.throws(() => verifySource(request, run, jobs, [{ ...descriptor, name: 'sealed-pr-preview-candidate' }]));
  assert.throws(() => verifySource(request, run, jobs, [descriptor, descriptor]));
  const host = { pr: '316', head: '036f2d1bc87d8b1a8b9ff6ec51eef277e2f9367c', source: '48869522232', repoId };
  const push = { ...run, id: Number(host.source), event: 'push',
    head_sha: '5193cab38cc770c5fd88349c6ac352fbf892b8e0',
    display_title: 'chore: prepare artifact for npm beta #316 ' + host.head + '\n\nRead-only package verification.' };
  const hostJobs = jobs.map(job => job.name === 'Consume exact package on macos-15'
    ? { ...job, name: 'Consume exact package on macos-latest' } : job);
  assert.throws(() => verifySource(host, push, jobs, [descriptor]));
  assert.equal(verifySource(host, push, hostJobs, [descriptor]), '4567');
  assert.throws(() => verifySource(host, { ...push, head_sha: run.head_sha }, hostJobs, [descriptor]));
  assert.throws(() => verifySource(host, { ...push, event: 'workflow_dispatch' }, hostJobs, [descriptor]));
  assert.throws(() => verifySource(host, { ...push, display_title: 'wrong title\n' + push.display_title }, hostJobs, [descriptor]));
  assert.throws(() => verifySource({ ...host, head }, push, hostJobs, [descriptor]));
  assert.throws(() => verifySource({ ...host, source }, { ...push, id: Number(source) }, hostJobs, [descriptor]));
  assert.throws(() => verifySource(host, { ...push, conclusion: 'failure' }, hostJobs, [descriptor]));
  const candidate = { pr: '358', head: 'a0ed85552f0ac3271a5a5533614be943e4114e63',
    source: '49022647688', integrity: 'sha512-Nx8WeL8OKJdxbJS90hklfCGo0n4HAB9FgElONqImZEC/LBMrcO0dgILBk2ZjS5cqI3N0/pqhwEjvY8BEofqxrQ==', repoId };
  const candidateRun = { ...push, id: Number(candidate.source), head_sha: 'dbf8fca3d0d2fb4fe37b539a58f342d982c1c972',
    display_title: 'chore: prepare artifact for npm beta #358 ' + candidate.head };
  const exactArtifact = { ...descriptor, id: 16637137365, digest: 'sha256:fb08df48992dae88fb5a5af29fe27ea6a0594a76ad83bff47d821587d6ad26c1' };
  assert.equal(verifySource(candidate, candidateRun, hostJobs, [exactArtifact]), '16637137365');
  assert.throws(() => verifySource({ ...candidate, pr: '357' }, candidateRun, hostJobs, [exactArtifact]));
  assert.throws(() => verifySource({ ...candidate, integrity: 'different' }, candidateRun, hostJobs, [exactArtifact]), /Unexpected sealed npm integrity/);
  assert.throws(() => verifySource(candidate, candidateRun, hostJobs, [{ ...exactArtifact, id: descriptor.id }]), /Unexpected verified artifact ID/);
  assert.throws(() => verifySource(candidate, candidateRun, hostJobs, [{ ...exactArtifact, digest: descriptor.digest }]), /Unexpected verified artifact digest/);
  assert.throws(() => verifySource(host, push, hostJobs.map(job => job.name === 'Protected npm staging'
    ? { ...job, conclusion: 'success' } : job), [descriptor]));
});

test('accepts the pinned npm JSON envelope and rejects another archive', () => {
  const id = { name: 'chvm', version: '1.12.1-beta.pr290.g' + 'a'.repeat(40) };
  const receipt = { ...id, integrity: 'sha512-expected' };
  assert.doesNotThrow(() => verifyNpmReceipt({ chvm: receipt }, id, receipt.integrity));
  assert.throws(() => verifyNpmReceipt({ chvm: { ...receipt, integrity: 'other' } }, id, receipt.integrity));
});

test('prints only a safe npm error code, not credential text', () => {
  assert.equal(npmFailureCode(JSON.stringify({ error: {code:'ENEEDAUTH', detail:'sensitive text'} })), 'ENEEDAUTH');
  assert.equal(npmFailureCode(JSON.stringify({ error: {code:'ENOENT\n'} })), 'UNKNOWN');
  assert.equal(npmFailureCode('unexpected stdout', 'npm error code E403\n' + 'sensitive test fixture'), 'E403');
  assert.equal(npmFailureCategory('', 'npm error provenance denied sensitive test fixture'), 'provenance/signing');
  assert.equal(npmFailureCode('unexpected stderr'), 'UNKNOWN');
});

test('requires an owner push that changes only the reviewed request manifest', () => {
  const before='b'.repeat(40), after='c'.repeat(40), head='a'.repeat(40);
  const event={ref:'refs/heads/main',before,after,forced:false,deleted:false,sender:{id:20},repository:{id:100,full_name:'amirkabiri/chvm',owner:{id:20}}};
  const env={GITHUB_REPOSITORY:'amirkabiri/chvm',GITHUB_REF:event.ref,GITHUB_EVENT_NAME:'push',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:after,GITHUB_ACTOR_ID:'20',GITHUB_REPOSITORY_ID:'100',GITHUB_REPOSITORY_OWNER_ID:'20'};
  const commit={sha:after,parents:[{sha:before}],files:[{filename:'.github/npm-beta-request.json',status:'added'}]};
  const request={pr:'290',head,source:'3333',integrity:'sha512-'+'a'.repeat(86)+'=='};
  assert.equal(readPublishRequest(event,env,commit,request).head,head);
  assert.throws(()=>readPublishRequest(event,{...env,GITHUB_EVENT_NAME:'issue_comment'},commit,request));
  assert.throws(()=>readPublishRequest({...event,forced:true},env,commit,request));
  assert.throws(()=>readPublishRequest(event,env,{...commit,files:[...commit.files,{filename:'src/cli.ts'}]},request));
  assert.throws(()=>readPublishRequest(event,env,{...commit,parents:[]},request));
  assert.throws(()=>readPublishRequest(event,env,commit,{...request,tag:'latest'}));
  assert.equal(readPublishRequest(event,env,commit,{...request,attempt:'2'}).attempt,'2');
  assert.throws(()=>readPublishRequest(event,env,commit,{...request,attempt:'2\n'}));
});

test('classifies the signing service failure without exposing the response body', () => {
  const code = 'TLOG_CREATE_ENTRY_ERROR';
  const raw = 'npm error code ' + code + '\n' +
    'npm error error creating tlog entry - (500) unexpected result from transparency log';
  assert.equal(npmFailureCode('', raw), code);
  assert.equal(npmFailureCode(JSON.stringify({ error: { code, detail: 'not logged' } })), code);
  assert.equal(npmFailureCategory('', raw), 'provenance/signing');
});

test('records only bounded reconciliation identifiers and the pre-publish stable tag', () => {
  const id = { pr: '316', head: 'a'.repeat(40), main: 'b'.repeat(40), run: '2222', token: 'never-recorded' };
  const integrity = 'sha512-' + 'Q'.repeat(86) + '==';
  const result = reconciliationReceipt(id, integrity, '1.16.3', '3333');
  assert.deepEqual(result, {
    state: 'accepted-public-verification-pending', pr: id.pr, head: id.head,
    sourceCommit: id.main, sourceRun: '2222', artifact: '3333',
    version: '1.12.1-beta.pr316.g' + id.head, tag: 'pr-316-g' + id.head,
    integrity, stableLatestBeforePublish: '1.16.3',
  });
  for (const values of [[id, 'invalid', '1.16.3', '3333'],
    [id, integrity, '1.16.3\nunexpected', '3333'],
    [id, integrity, '1.16.3', '3333\nunexpected']]) {
    assert.throws(() => reconciliationReceipt(...values));
  }
});


test('compares the exact reviewed preview policy without granting publish authority', () => {
  const rows = previewPolicyFiles.map((path, i) => ({ path, mode: '100644', type: 'blob', sha: String(i + 1).repeat(40) }));
  const fingerprint = comparePreviewPolicy(rows, [...rows].reverse());
  assert.match(fingerprint, /^sha256:[a-f0-9]{64}$/);
  assert.equal(comparePreviewPolicy(rows, rows), fingerprint);
  for (const replaced of [
    { ...rows[0], sha: 'a'.repeat(40) },
    { ...rows[0], mode: '120000' },
    { ...rows[0], mode: '100755' },
    { ...rows[0], type: 'tree' },
    { ...rows[0], sha: '123' },
    { ...rows[0], sha: 123 },
    { ...rows[0], path: 'scripts/npm-preview/another.mjs' },
    rows[1],
  ]) assert.throws(() => comparePreviewPolicy(rows, [replaced, ...rows.slice(1)]));
  assert.throws(() => comparePreviewPolicy(rows, rows.slice(1)));
  assert.throws(() => comparePreviewPolicy([...rows, rows[0]], rows));
});

test('binds the preview policy projection to exact GitHub commit and tree replies', async () => {
  const commitSha = 'a'.repeat(40), treeSha = 'b'.repeat(40);
  const rows = previewPolicyFiles.map((path, i) => ({ path, mode: '100644', type: 'blob', sha: String(i + 1).repeat(40) }));
  const commit = { sha: commitSha, tree: { sha: treeSha } };
  const reply = { sha: treeSha, truncated: false, tree: [...rows, { path: 'README.md' }] };
  const calls = [];
  const get = async path => {
    calls.push(path);
    if (path === 'git/commits/' + commitSha) return commit;
    assert.equal(path, 'git/trees/' + treeSha + '?recursive=1');
    return reply;
  };
  assert.deepEqual(await loadPreviewPolicy(commitSha, get), rows);
  assert.deepEqual(calls, ['git/commits/' + commitSha, 'git/trees/' + treeSha + '?recursive=1']);
  await assert.rejects(loadPreviewPolicy('main', () => assert.fail('a mutable ref must not be fetched')));
  await assert.rejects(loadPreviewPolicy(commitSha, async () => ({ ...commit, sha: treeSha })), /different commit/);
  for (const changed of [
    { ...reply, sha: commitSha },
    { ...reply, truncated: true },
    { ...reply, truncated: undefined },
    { ...reply, tree: [...rows, rows[0]] },
    { ...reply, tree: rows.slice(1) },
    { ...reply, tree: [ { ...rows[0], mode: '120000' }, ...rows.slice(1) ] },
  ]) await assert.rejects(loadPreviewPolicy(commitSha, async path =>
    path.startsWith('git/commits/') ? commit : changed));
});
