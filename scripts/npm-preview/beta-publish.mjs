import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyActiveHead } from './beta-request.mjs';
import { checkRegistry, identity, verify, verifyReview } from './preview.mjs';

const repo = 'amirkabiri/chvm';
const registry = 'https://registry.npmjs.org';
const sourceWorkflow = 447734246;
const trustedSourceCommit = '5817e33f4488d960cdce053eaee6e597b6d5f48b';
// Only these exact reviewed read-only owner pushes are eligible for a host preview.
const reviewedHostArtifacts = Object.freeze({
  '358': Object.freeze({
    pr: '358',
    head: 'a0ed85552f0ac3271a5a5533614be943e4114e63',
    run: '49022647688',
    commit: 'dbf8fca3d0d2fb4fe37b539a58f342d982c1c972',
    artifact: '16637137365',
    digest: 'sha256:fb08df48992dae88fb5a5af29fe27ea6a0594a76ad83bff47d821587d6ad26c1',
    integrity: 'sha512-Nx8WeL8OKJdxbJS90hklfCGo0n4HAB9FgElONqImZEC/LBMrcO0dgILBk2ZjS5cqI3N0/pqhwEjvY8BEofqxrQ==',
  }),
  '316': Object.freeze({
    pr: '316',
    head: '036f2d1bc87d8b1a8b9ff6ec51eef277e2f9367c',
    run: '48869522232',
    commit: '5193cab38cc770c5fd88349c6ac352fbf892b8e0',
  }),
});
const requiredJobs = [
  'Verify the reviewed exact PR head',
  'Build the reviewed PR in an unprivileged job',
  'Seal the same-run package in a trusted read-only job',
  'Consume exact package on ubuntu-24.04',
  'Consume exact package on windows-2025',
  'Verify the npm staging handoff without npm credentials',
];
const idPattern = /^[1-9][0-9]{0,14}$/;

const requestFile = '.github/npm-beta-request.json';
const shaPattern = /^[a-f0-9]{40}$/;
export function readPublishRequest(event, env, commit, request) {
  assert.equal(env.GITHUB_REPOSITORY, repo);
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(env.GITHUB_EVENT_NAME, 'push', 'npm requires a permitted publishing event');
  assert.equal(env.GITHUB_RUN_ATTEMPT, '1', 'Request must be a new push');
  assert.equal(event.ref, env.GITHUB_REF);
  assert.equal(event.deleted, false);
  assert.equal(event.forced, false);
  assert.match(env.GITHUB_SHA, shaPattern);
  assert.match(event.before, shaPattern);
  assert.equal(event.after, env.GITHUB_SHA);
  assert.equal(event.repository?.full_name, repo);
  const repoId = String(event.repository.id), owner = String(event.repository.owner?.id);
  assert.match(repoId, idPattern);
  assert.match(owner, idPattern);
  assert.equal(repoId, env.GITHUB_REPOSITORY_ID);
  assert.equal(owner, env.GITHUB_REPOSITORY_OWNER_ID);
  assert.equal(owner, env.GITHUB_ACTOR_ID);
  assert.equal(owner, String(event.sender?.id));
  assert.equal(commit.sha, env.GITHUB_SHA);
  assert.deepEqual(commit.parents?.map(x => x.sha), [event.before], 'Requires a single reviewed request commit');
  assert.equal(commit.files?.length, 1, 'Release request must be the only change in the commit');
  assert.equal(commit.files[0].filename, requestFile);
  assert.ok(['added','modified'].includes(commit.files[0].status));
  assert.deepEqual(Object.keys(request).sort(), (Object.hasOwn(request, 'attempt') ? ['attempt','head','integrity','pr','source'] : ['head','integrity','pr','source']));
  assert.ok([request.pr, request.source, request.head, request.integrity].every(s => typeof s === 'string' && s.trim() === s));
  assert.match(request.pr, idPattern);
  assert.match(request.source, idPattern);
  assert.match(request.head, shaPattern);
  assert.match(request.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
  if (Object.hasOwn(request, 'attempt')) assert.match(request.attempt, /^[2-9]$/, 'Expected a bounded, explicit retry ordinal');
  return { ...request, repoId };
}

export function verifySource(request, run, jobs, artifacts) {
  assert.equal(String(run.id), request.source);
  assert.equal(run.workflow_id, sourceWorkflow);
  assert.equal(run.head_branch, 'main');
  assert.equal(String(run.repository?.id), request.repoId);
  assert.equal(run.path, '.github/workflows/npm-pr-preview.yml');
  let host;
  if (run.event === 'push') {
    assert.ok(Object.hasOwn(reviewedHostArtifacts, request.pr), 'Owner-push source is not the reviewed host beta run');
    host = reviewedHostArtifacts[request.pr];
    const { pr, head, run: source, commit } = host;
    assert.deepEqual([request.pr, request.head, request.source, run.head_sha],
      [pr, head, source, commit], 'Owner-push source is not the reviewed host beta run');
    assert.equal(run.display_title?.split('\n')[0], `chore: prepare artifact for npm beta #${pr} ${head}`);
  } else {
    assert.equal(run.event, 'workflow_dispatch');
    assert.equal(run.head_sha, trustedSourceCommit, 'Source workflow revision is not yet admitted');
    assert.equal(run.display_title, `npm PR preview #${request.pr} ${request.head} artifact`);
  }
  assert.equal(run.status, 'completed');
  assert.equal(run.conclusion, 'success');
  assert.equal(run.run_attempt, 1);
  const macConsumer = run.event === 'push' ? 'macos-latest' : 'macos-15';
  for (const name of [...requiredJobs, 'Consume exact package on ' + macConsumer]) {
    const evidence = jobs.filter(row => row.name === name);
    assert.equal(evidence.length, 1, 'Missing unique source check: ' + name);
    assert.equal(evidence[0].conclusion, 'success');
  }
  const stage = jobs.filter(row => row.name === 'Protected npm staging');
  assert.equal(stage.length, 1);
  assert.equal(stage[0].conclusion, 'skipped');
  const ready = artifacts.filter(row => row.name === 'verified-downloadable-pr-preview');
  assert.equal(ready.length, 1);
  assert.equal(ready[0].expired, false);
  assert.match(String(ready[0].id), idPattern);
  assert.match(ready[0].digest ?? '', /^sha256:[a-f0-9]{64}$/);
  if (host?.artifact) {
    assert.equal(String(ready[0].id), host.artifact, 'Unexpected verified artifact ID');
    assert.equal(ready[0].digest, host.digest, 'Unexpected verified artifact digest');
    assert.equal(request.integrity, host.integrity, 'Unexpected sealed npm integrity');
  }
  return String(ready[0].id);
}

async function get(url, auth) {
  const headers = { Accept: 'application/json', 'Cache-Control': 'no-cache', 'User-Agent': 'chvm-beta-release' };
  if (auth) {
    headers.Authorization = 'Bearer ' + auth;
    headers.Accept = 'application/vnd.github+json';
    headers['X-GitHub-Api-Version'] = '2022-11-28';
  }
  const res = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(12_000) });
  assert.equal(res.status, 200, 'Verification service did not return success');
  return res.json();
}

async function active(request, id, event, env, gh) {
  const [pull, reviews] = await Promise.all([
    gh(`pulls/${request.pr}`), gh(`pulls/${request.pr}/reviews?per_page=100`),
  ]);
  assert.ok(Array.isArray(reviews) && reviews.length < 100, 'Review evidence is incomplete');
  verifyActiveHead(request, pull);
  const actor = event.sender.login;
  assert.match(actor ?? '', /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/);
  const permission = await gh(`collaborators/${encodeURIComponent(actor)}/permission`);
  assert.equal(permission.permission, 'admin', 'Request actor is no longer a repository administrator');
  assert.equal(String(permission.user?.id), env.GITHUB_ACTOR_ID);
  verifyReview(id, pull, reviews, { actor, actorId: env.GITHUB_ACTOR_ID, acknowledgment: request.head, collaborator: permission });
}

export function npmArgs(cli, path, tag, config, global, dry) {
  assert.equal(tag, tag.trim(), 'Unexpected whitespace in preview tag');
  assert.match(tag, /^pr-[1-9][0-9]{0,14}-g[a-f0-9]{40}$/);
  const argv = [cli, 'publish', path, '--tag', tag, '--ignore-scripts', '--access', 'public', '--registry', registry,
    '--userconfig', config, '--globalconfig', global, '--json', '--fetch-retries=0', '--fetch-timeout=30000'];
  if (dry) argv.push('--dry-run', '--offline');
  return argv;
}

export function verifyNpmReceipt(json, id, integrity) {
  const result = json.chvm ?? json;
  if (json.chvm) assert.deepEqual(Object.keys(json), ['chvm']);
  assert.equal(result.name, id.name);
  assert.equal(result.version, id.version);
  assert.equal(result.integrity, integrity);
}

async function diagnoseAuth(env) {
  assert.equal(env.BETA_ENABLED, 'true', 'Direct beta release is not enabled');
  assert.equal(env.GITHUB_WORKFLOW_REF, repo + '/.github/workflows/npm-pr-beta.yml@refs/heads/main');
  assert.ok(env.ACTIONS_ID_TOKEN_REQUEST_TOKEN && env.ACTIONS_ID_TOKEN_REQUEST_URL, 'Missing GitHub OIDC');
  const oidc = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  assert.equal(oidc.protocol, 'https:');
  oidc.searchParams.append('audience', 'npm:registry.npmjs.org');
  const reply = await fetch(oidc, { redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { Accept: 'application/json', Authorization: 'Bearer ' + env.ACTIONS_ID_TOKEN_REQUEST_TOKEN } });
  console.log('GitHub OIDC token HTTP status:', reply.status);
  assert.equal(reply.status, 200, 'GitHub OIDC request failed');
  const { value } = await reply.json();
  assert.equal(typeof value, 'string', 'GitHub response did not contain a token');
  const exchange = await fetch(registry + '/-/npm/v1/oidc/token/exchange/package/chvm', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { Accept: 'application/json', Authorization: 'Bearer ' + value },
  });
  console.log('npm OIDC exchange HTTP status:', exchange.status);
  if (exchange.status !== 201) {
    const payload = await exchange.json().catch(() => ({}));
    const msg = [payload?.error, payload?.message].filter(s => typeof s === 'string').join(' ');
    const reason = /expir/i.test(msg) ? 'expired binding' :
      /not found|does not exist|no matching|not configured/i.test(msg) ? 'binding not found' :
      /scope|not allowed|permission/i.test(msg) ? 'permission or scope refused' : 'undisclosed';
    console.log('npm OIDC classified reason:', reason);
    throw new Error('npm did not issue a scoped token; no package write attempted');
  }
  const data = await exchange.json();
  assert.equal(typeof data.token, 'string', 'npm response did not contain a scoped token');
  console.log('npm accepted the binding and returned a scoped token; token discarded, no package write.');
}

export function npmFailureCode(stdout, stderr = '') {
  try {
    const value = JSON.parse(String(stdout));
    const code = value?.error?.code;
    if (typeof code === 'string' && /^(?:E[A-Z0-9_]{2,30}|TLOG_CREATE_ENTRY_ERROR)$/.test(code) && code === code.trim()) return code;
  } catch { /* Fall back to npm's plain error code, not the message. */ }
  return /(?:^|\n)npm (?:error|ERR!) code (E[A-Z0-9_]{2,30}|TLOG_CREATE_ENTRY_ERROR)(?:\r?\n|$)/.exec(String(stderr))?.[1] ?? 'UNKNOWN';
}

export function npmFailureCategory(stdout, stderr) {
  // Only fixed output labels are allowed; npm's messages may contain auth material.
  const data = String(stdout).slice(0, 65536) + '\n' + String(stderr).slice(0, 65536);
  const tests = [
    [/(?:sigstore|fulcio|rekor|provenance|transparency log|TLOG_CREATE_ENTRY_ERROR)/i, 'provenance/signing'],
    [/(?:already|previously) published|cannot publish over/i, 'version collision'],
    [/access.*public|unscoped|private package/i, 'package visibility'],
    [/one.time password|two.factor|otp/i, '2FA policy'],
    [/invalid token|not logged in|requires you to be logged in|ENEEDAUTH|OIDC/i, 'authentication'],
    [/forbidden|permission|not allowed|denied/i, 'authorization'],
    [/ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENETUNREACH|ENOTFOUND/i, 'network'],
    [/unknown option|invalid argument|not a function|unexpected token/i, 'CLI usage or parser'],
  ];
  return tests.find(([pattern]) => pattern.test(data))?.[1] ?? 'unclassified';
}

// Nested npm output may contain credentials. Record only validated release identifiers.
export function reconciliationReceipt(id, integrity, stable, artifact) {
  const reviewed = identity(id);
  assert.match(integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
  assert.match(stable, /^\d+\.\d+\.\d+$/);
  assert.match(artifact, idPattern);
  return {
    state: 'accepted-public-verification-pending',
    pr: reviewed.pr, head: reviewed.head, sourceCommit: reviewed.main,
    sourceRun: reviewed.run, artifact, version: reviewed.version, tag: reviewed.tag,
    integrity, stableLatestBeforePublish: stable,
  };
}

function appendSummary(path, line) {
  if (!path) return;
  try {
    appendFileSync(path, line);
  } catch {
    // Logging cannot turn an accepted npm write into a failed submission.
    console.warn('Could not add the npm receipt to the job summary; see the job log.');
  }
}

async function main() {
  const [mode, folder] = process.argv.slice(2), env = process.env;
  assert.ok(['admit', 'rehearse', 'publish'].includes(mode));
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  assert.equal(env.GITHUB_EVENT_NAME, 'push');
  assert.match(env.GITHUB_SHA, shaPattern);
  assert.ok(env.GH_TOKEN);
  const gh = endpoint => get(`https://api.github.com/repos/${repo}/${endpoint}`, env.GH_TOKEN);
  const data = JSON.parse(readFileSync(resolve(requestFile), 'utf8'));
  const request = readPublishRequest(event, env, await gh(`commits/${env.GITHUB_SHA}`), data);
  const source = `actions/runs/${request.source}`;
  const [run, j, a] = await Promise.all([gh(source), gh(source + '/jobs?per_page=100'), gh(source + '/artifacts?per_page=100')]);
  assert.equal(j.jobs.length, j.total_count);
  assert.equal(a.artifacts.length, a.total_count);
  const artifact = verifySource(request, run, j.jobs, a.artifacts);
  const id = identity({ pr: request.pr, head: request.head, main: run.head_sha, run: request.source });
  if (mode === 'admit') {
    await active(request, id, event, env, gh);
    appendFileSync(env.GITHUB_OUTPUT, `artifact=${artifact}\nsource=${request.source}\n`);
    return;
  }
  assert.equal(env.BETA_ARTIFACT, artifact);
  const bytes = verify(id, folder, request.integrity, 'success');
  const dry = mode === 'rehearse';
  if (dry) assert.ok(!env.ACTIONS_ID_TOKEN_REQUEST_TOKEN, 'Read-only proof must not have OIDC');
  else {
    assert.equal(env.BETA_ENABLED, 'true', 'Direct beta release is not enabled');
    assert.equal(env.GITHUB_WORKFLOW_REF, repo + '/.github/workflows/npm-pr-beta.yml@refs/heads/main');
    assert.ok(env.ACTIONS_ID_TOKEN_REQUEST_TOKEN && env.ACTIONS_ID_TOKEN_REQUEST_URL, 'Missing npm OIDC');
  }
  const cli = realpathSync(env.BETA_NPM_CLI);
  assert.match(cli, /\/npm\/bin\/npm-cli\.js$/);
  const scratch = mkdtempSync(join(tmpdir(), 'chvm-beta-publish-'));
  try {
    const config = join(scratch, 'user.npmrc'), global = join(scratch, 'global.npmrc'), path = join(scratch, 'preview.tgz');
    writeFileSync(config, '', { flag: 'wx', mode: 0o600 });
    writeFileSync(global, '', { flag: 'wx', mode: 0o600 });
    writeFileSync(path, bytes, { flag: 'wx', mode: 0o400 });
    const childEnv = { HOME: scratch, PATH: env.PATH, CI: 'true' };
    for (const k of ['GITHUB_ACTIONS', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT', 'GITHUB_SERVER_URL', 'GITHUB_REPOSITORY', 'GITHUB_SHA', 'GITHUB_REF', 'GITHUB_EVENT_NAME', 'GITHUB_WORKFLOW_REF', 'GITHUB_REPOSITORY_ID', 'GITHUB_REPOSITORY_OWNER_ID', 'RUNNER_ENVIRONMENT'])
      if (env[k]) childEnv[k] = env[k];
    if (!dry) for (const k of ['ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'ACTIONS_ID_TOKEN_REQUEST_URL']) childEnv[k] = env[k];
    let stable;
    if (!dry) {
      await diagnoseAuth(env);
      const packument = await get(registry + '/chvm');
      checkRegistry(id, packument);
      stable = packument['dist-tags'].latest;
      console.log('Stable npm latest before publish: ' + stable);
    }
    await active(request, id, event, env, gh);
    const result = JSON.parse(execFileSync(process.execPath, npmArgs(cli, path, id.tag, config, global, dry), {
      cwd: scratch, env: childEnv, encoding: 'utf8', timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'],
    }));
    verifyNpmReceipt(result, id, request.integrity);
    console.log(`${dry ? 'Verified direct npm publish dry run' : 'npm acknowledged exact beta'}: ${id.version} ${id.tag} ${request.integrity}`);
    if (!dry) {
      const receipt = JSON.stringify(reconciliationReceipt(id, request.integrity, stable, artifact));
      console.log('Read-only reconciliation receipt: ' + receipt);
      appendSummary(env.GITHUB_STEP_SUMMARY,
        '### npm accepted; public verification pending\n\n' +
        'Do not repeat the publish. Use the read-only reconciliation check.\n\n' +
        '```json\n' + receipt + '\n```\n\n');
      for (let attempt = 0; attempt < 30; attempt++) {
        const after = await get(registry + '/chvm');
        assert.equal(after['dist-tags'].latest, stable, 'Stable latest changed; investigate');
        if (after.versions[id.version] && after['dist-tags'][id.tag]) {
          assert.equal(after['dist-tags'][id.tag], id.version);
          assert.equal(after.versions[id.version].dist.integrity, request.integrity);
          console.log('Exact npm version and immutable tag are public; stable latest is unchanged.');
          appendSummary(env.GITHUB_STEP_SUMMARY, '### Public version and tag are visible\n\n');
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 3000));
      }
      throw new Error('npm acknowledgment received; public metadata still pending, do not republish');
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  main().catch(error => {
    console.error(error?.status !== undefined ? 'npm command failed (' + npmFailureCode(error.stdout, error.stderr) + '; ' + npmFailureCategory(error.stdout, error.stderr) + '); inspect registry before retrying' : String(error.message).split('\n')[0]);
    process.exitCode = 1;
  });
