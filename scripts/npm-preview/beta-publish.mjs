import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseBetaRequest, verifyActiveHead } from './beta-request.mjs';
import { checkRegistry, identity, verify, verifyReview } from './preview.mjs';

const repo = 'amirkabiri/chvm';
const registry = 'https://registry.npmjs.org';
const sourceWorkflow = 447734246;
const trustedSourceCommit = '5817e33f4488d960cdce053eaee6e597b6d5f48b';
const requiredJobs = [
  'Verify the reviewed exact PR head',
  'Build the reviewed PR in an unprivileged job',
  'Seal the same-run package in a trusted read-only job',
  'Consume exact package on ubuntu-24.04',
  'Consume exact package on macos-15',
  'Consume exact package on windows-2025',
  'Verify the npm staging handoff without npm credentials',
];
const idPattern = /^[1-9][0-9]{0,14}$/;

export function readPublishRequest(event, env) {
  const body = event?.comment?.body;
  assert.equal(typeof body, 'string');
  const m = /^\/chvm-beta-publish ([a-f0-9]{40}) ([1-9][0-9]{0,14}) (sha512-[A-Za-z0-9+/]{86}==)$/.exec(body);
  assert.ok(m && m[0] === body, 'Expected exact head, source run and tarball integrity');
  const owned = parseBetaRequest({ ...event, comment: { ...event.comment, body: '/chvm-beta-check ' + m[1] } }, env);
  return { ...owned, source: m[2], integrity: m[3] };
}

export function verifySource(request, run, jobs, artifacts) {
  assert.equal(String(run.id), request.source);
  assert.equal(run.workflow_id, sourceWorkflow);
  assert.equal(run.event, 'workflow_dispatch');
  assert.equal(run.head_branch, 'main');
  assert.equal(run.head_sha, trustedSourceCommit, 'Source workflow revision is not yet admitted');
  assert.equal(String(run.repository?.id), request.repoId);
  assert.equal(run.path, '.github/workflows/npm-pr-preview.yml');
  assert.equal(run.display_title, `npm PR preview #${request.pr} ${request.head} artifact`);
  assert.equal(run.status, 'completed');
  assert.equal(run.conclusion, 'success');
  assert.equal(run.run_attempt, 1);
  for (const name of requiredJobs) {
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
  const actor = event.comment.user.login;
  assert.match(actor ?? '', /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/);
  const permission = await gh(`collaborators/${encodeURIComponent(actor)}/permission`);
  assert.equal(permission.permission, 'admin', 'Request actor is no longer a repository administrator');
  assert.equal(String(permission.user?.id), env.GITHUB_ACTOR_ID);
  verifyReview(id, pull, reviews, { actor, actorId: env.GITHUB_ACTOR_ID, acknowledgment: request.head, collaborator: permission });
}

export function npmArgs(cli, path, tag, config, global, dry) {
  assert.equal(tag, tag.trim(), 'Unexpected whitespace in preview tag');
  assert.match(tag, /^pr-[1-9][0-9]{0,14}-g[a-f0-9]{40}$/);
  const argv = [cli, 'publish', path, '--tag', tag, '--ignore-scripts', '--registry', registry,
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

async function main() {
  const [mode, folder] = process.argv.slice(2), env = process.env;
  assert.ok(['admit', 'rehearse', 'publish'].includes(mode));
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  const request = readPublishRequest(event, env);
  assert.ok(env.GH_TOKEN);
  const gh = endpoint => get(`https://api.github.com/repos/${repo}/${endpoint}`, env.GH_TOKEN);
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
      const packument = await get(registry + '/chvm');
      checkRegistry(id, packument);
      stable = packument['dist-tags'].latest;
    }
    await active(request, id, event, env, gh);
    const result = JSON.parse(execFileSync(process.execPath, npmArgs(cli, path, id.tag, config, global, dry), {
      cwd: scratch, env: childEnv, encoding: 'utf8', timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'],
    }));
    verifyNpmReceipt(result, id, request.integrity);
    console.log(`${dry ? 'Verified direct npm publish dry run' : 'npm acknowledged exact beta'}: ${id.version} ${id.tag} ${request.integrity}`);
    if (!dry) {
      for (let attempt = 0; attempt < 30; attempt++) {
        const after = await get(registry + '/chvm');
        assert.equal(after['dist-tags'].latest, stable, 'Stable latest changed; investigate');
        if (after.versions[id.version] && after['dist-tags'][id.tag]) {
          assert.equal(after['dist-tags'][id.tag], id.version);
          assert.equal(after.versions[id.version].dist.integrity, request.integrity);
          console.log('Exact npm version and immutable tag are public; stable latest is unchanged.');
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
    console.error(error?.status !== undefined ? 'npm command failed; inspect registry before retrying' : String(error.message).split('\n')[0]);
    process.exitCode = 1;
  });
