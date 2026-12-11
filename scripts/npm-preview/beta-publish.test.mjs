import assert from 'node:assert/strict';
import { test } from 'node:test';
import { npmArgs, verifySource, verifyNpmReceipt, npmFailureCode } from './beta-publish.mjs';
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
  assert.throws(() => verifySource(request, { ...run, run_attempt: 2 }, jobs, [descriptor]));
  assert.throws(() => verifySource(request, run, jobs.slice(1), [descriptor]));
  assert.throws(() => verifySource(request, run, jobs, [{ ...descriptor, name: 'sealed-pr-preview-candidate' }]));
  assert.throws(() => verifySource(request, run, jobs, [descriptor, descriptor]));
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
  assert.equal(npmFailureCode('unexpected stderr'), 'UNKNOWN');
});
