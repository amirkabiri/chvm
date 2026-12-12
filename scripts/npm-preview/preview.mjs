import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, appendFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const repository = 'amirkabiri/chvm';
const archive = 'preview.tgz';
const descriptor = 'preview.json';
const stageStep = 'Send the exact archive to npm staging';
// Fixed version namespace, independent of changes to main or PR package.json. Never rotate for an already issued head.
const base = '1.12.1';
const npmRegistry = 'https://registry.npmjs.org';
const MAX_COMPRESSED = 4 * 1024 * 1024;
const MAX_FILES = 8 * 1024 * 1024;
const decimal = /^[1-9][0-9]{0,14}$/;
const sha = /^[a-f0-9]{40}$/;
const ACCESS_REVIEW = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const pushRequestPath = '.github/npm-preview-build-request.json';
const requiredFiles = ['package.json', 'dist/cli.cjs', 'README.md', 'CHANGELOG.md', 'LICENSE'];
const permittedFiles = new Set(requiredFiles);

export function identity({ pr, head, main, run }) {
  assert.match(pr ?? '', decimal, 'Expected a positive PR number');
  assert.match(head ?? '', sha, 'Expected a full lowercase PR SHA');
  assert.match(main ?? '', sha, 'Expected the full workflow commit');
  assert.match(run ?? '', decimal, 'Expected a workflow run ID');
  return { pr, head, main, run, name: 'chvm', base,
    version: `${base}-beta.pr${pr}.g${head}`, tag: `pr-${pr}-g${head}` };
}

function hasIndependentReview(id, pull, reviews) {
  assert.equal(pull.number, Number(id.pr), 'Wrong PR returned by GitHub');
  assert.equal(pull.state, 'open', 'PR is no longer open');
  assert.equal(pull.draft, false, 'PR is a draft');
  assert.equal(pull.base?.repo?.full_name, repository, 'Wrong base repository');
  assert.equal(pull.base?.ref, 'main', 'Expected PR targeting main');
  assert.equal(pull.head?.sha, id.head, 'PR head changed; review and dispatch the exact current SHA');
  assert.ok(pull.head?.repo, 'PR head source is unavailable');
  assert.ok(Array.isArray(reviews), 'Missing GitHub review evidence');
  const latest = new Map();
  for (const review of reviews) {
    if (!review?.user?.id || !ACCESS_REVIEW.has(review.author_association) ||
        !['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state) ||
        review.user.id === pull.user?.id) continue;
    latest.set(review.user.id, review);
  }
  assert.ok(![...latest.values()].some(row => row.state === 'CHANGES_REQUESTED'),
    'A repository reviewer still requests changes');
  return [...latest.values()].some(row => row.state === 'APPROVED' && row.commit_id === id.head);
}

function acknowledgedAuthor(id, pull, confirmation) {
  assert.ok(confirmation.acknowledgment, 'No repository reviewer approved this exact PR head');
  assert.equal(confirmation.acknowledgment, id.head, 'Self-review acknowledgment must repeat the exact current head SHA');
  assert.equal(pull.head?.repo?.full_name, repository, 'A fork PR requires an independent review');
  assert.match(confirmation.actor ?? '', /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/, 'Missing a verified workflow actor');
  assert.match(confirmation.actorId ?? '', decimal, 'Missing a verified workflow actor ID');
  assert.equal(pull.user?.type, 'User', 'Self-review requires a GitHub user who authored this PR');
  assert.equal(String(pull.user?.id), confirmation.actorId, 'Only the PR author can acknowledge their review');
  assert.equal(pull.user?.login?.toLowerCase(), confirmation.actor.toLowerCase(), 'Workflow actor does not match the PR author');
  return confirmation.actor;
}

export function verifyReview(id, pull, reviews, confirmation = {}) {
  if (hasIndependentReview(id, pull, reviews)) return 'independent review';
  const actor = acknowledgedAuthor(id, pull, confirmation);
  const evidence = confirmation.collaborator;
  // GitHub maps maintain to the base role write and triage to read.
  assert.ok(['write', 'admin'].includes(evidence?.permission), 'Self-review requires verified repository write, maintain or admin access');
  assert.equal(String(evidence.user?.id), confirmation.actorId, 'Permission evidence belongs to a different GitHub user');
  assert.equal(evidence.user?.login?.toLowerCase(), actor.toLowerCase(), 'Permission evidence belongs to a different GitHub login');
  assert.equal(evidence.user?.type, 'User', 'Permission evidence does not identify a GitHub user');
  return 'maintainer exact-head acknowledgment';
}

function regular(path, max) {
  const ls = lstatSync(path);
  assert.ok(ls.isFile() && ls.nlink === 1 && ls.size <= max, 'Invalid preview input file');
  return readFileSync(path);
}

// npm package files use short USTAR names. Reject all extensions, duplicate names, links,
// non-canonical paths, and unexpected headers; never extract or execute archive content.
export function inspect(bytes, id) {
  assert.ok(bytes.length > 0 && bytes.length <= MAX_COMPRESSED, 'Preview exceeds compressed size limit');
  const tar = gunzipSync(bytes, { maxOutputLength: MAX_FILES });
  assert.equal(tar.length % 512, 0, 'Invalid tar block size');
  const files = new Map();
  const field = (row, a, b) => {
    const bytes = row.subarray(a, b);
    assert.ok(bytes.every(value => value < 128), 'Unexpected tar field encoding');
    return bytes.toString('ascii').replace(/\0.*$/s, '');
  };
  const octal = (row, a, b) => {
    const raw = field(row, a, b).trim();
    assert.match(raw, /^[0-7]+$/, 'Invalid tar numeric field');
    return Number.parseInt(raw, 8);
  };
  for (let offset = 0; ; ) {
    assert.ok(offset + 512 <= tar.length, 'Missing end-of-archive blocks');
    const row = tar.subarray(offset, offset + 512);
    if (row.every(value => value === 0)) {
      assert.ok(tar.length - offset >= 1024 && tar.subarray(offset).every(value => value === 0),
        'Invalid data after tar members');
      break;
    }
    assert.equal(field(row, 257, 263), 'ustar', 'Unexpected tar dialect');
    assert.ok(row.subarray(345, 500).every(value => value === 0), 'Unexpected tar name prefix');
    assert.ok(row[156] === 0 || row[156] === 48, 'Only regular tar members are allowed');
    assert.ok(row.subarray(157, 257).every(value => value === 0), 'Unexpected tar link field');
    assert.equal(row.reduce((sum, n, i) => sum + (i >= 148 && i < 156 ? 32 : n), 0),
      octal(row, 148, 156), 'Invalid tar checksum');
    const path = field(row, 0, 100);
    assert.match(path, /^package\//, 'Unexpected tar member root');
    const name = path.slice('package/'.length);
    assert.ok(permittedFiles.has(name) && !files.has(name), 'Unexpected or duplicate tar member');
    const size = octal(row, 124, 136);
    const next = offset + 512 + Math.ceil(size / 512) * 512;
    assert.ok(next <= tar.length, 'Truncated tar member');
    files.set(name, tar.subarray(offset + 512, offset + 512 + size));
    offset = next;
  }
  for (const name of requiredFiles) assert.ok(files.get(name)?.length, `Missing preview package member: ${name}`);
  const manifest = JSON.parse(files.get('package.json').toString('utf8'));
  assert.equal(manifest.name, id.name, 'Wrong npm package name');
  assert.equal(manifest.version, id.version, 'Wrong npm package version');
  assert.ok(['dist/cli.cjs', './dist/cli.cjs'].includes(manifest.bin?.chvm), 'Wrong npm bin');
  assert.deepEqual(Object.keys(manifest.bin), ['chvm'], 'Unexpected npm binaries');
  // npm's publish helper reads manifest.tag even when --tag was supplied, and
  // publishConfig may supply arbitrary npm config. Allow only this CLI's metadata.
  const allowedMetadata = new Set(['name', 'version', 'description', 'homepage', 'bugs', 'type',
    'main', 'bin', 'scripts', 'keywords', 'author', 'repository', 'license', 'engines', 'files',
    'devDependencies', 'packageManager']);
  for (const key of Object.keys(manifest)) {
    assert.ok(allowedMetadata.has(key), `Unexpected preview package field: ${key}`);
  }
  for (const script of ['preinstall', 'install', 'postinstall', 'prepare']) {
    assert.ok(!Object.hasOwn(manifest.scripts ?? {}, script), 'Preview install lifecycle scripts are not allowed');
  }
  assert.equal(manifest.repository?.url, `https://github.com/${repository}.git`, 'Wrong source repository in preview package');
  return `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
}

export function verify(id, folder, integrity, smoke) {
  assert.equal(smoke, 'success', 'Missing successful three-OS smoke evidence');
  assert.match(integrity ?? '', /^sha512-[A-Za-z0-9+/]{86}==$/, 'Missing trusted seal integrity');
  assert.deepEqual(readdirSync(folder).sort(), [descriptor, archive].sort(), 'Unexpected preview artifact files');
  const parsed = JSON.parse(regular(join(folder, descriptor), 2048).toString('utf8'));
  assert.deepEqual(parsed, { ...id, integrity }, 'Preview descriptor mismatch');
  const bytes = regular(join(folder, archive), MAX_COMPRESSED);
  assert.equal(inspect(bytes, id), integrity, 'Preview tarball does not match the seal');
  return bytes;
}

export function checkRegistry(id, packument) {
  assert.equal(packument.name, id.name, 'Wrong registry package');
  assert.ok(packument.versions && typeof packument.versions === 'object', 'Missing registry versions');
  const tags = packument['dist-tags'];
  assert.match(tags?.latest ?? '', /^\d+\.\d+\.\d+$/, 'Unexpected stable latest tag');
  assert.ok(!Object.hasOwn(tags, id.tag) && !Object.hasOwn(packument.versions, id.version),
    'This preview tag or version is already published; do not overwrite it');
}

export function checkPriorJobs(jobs) {
  assert.ok(Array.isArray(jobs), 'Missing previous staging job evidence');
  for (const job of jobs) {
    if (job.name !== 'Protected npm staging' || job.conclusion === 'skipped') continue;
    assert.ok(Array.isArray(job.steps), 'Missing prior protected steps');
    const send = job.steps.find(step => step.name === stageStep);
    assert.ok(send?.conclusion === 'skipped', 'Previous submission was possible; inspect pending npm stages, do not retry');
  }
}

const gh = async (endpoint, token = process.env.GH_TOKEN) => {
  assert.ok(token, 'Missing read-only GitHub token');
  return get(`https://api.github.com/repos/${repository}/${endpoint}`, token);
};
async function get(url, token) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: 'error', headers: {
    Accept: token ? 'application/vnd.github+json' : 'application/json', 'User-Agent': 'chvm-npm-preview',
    ...(token ? { Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' } : {}),
    'Cache-Control': 'no-cache',
  } });
  assert.equal(response.status, 200, 'Preview validation service did not return complete evidence');
  return response.json();
}
async function pages(endpoint, key, query) {
  const all = [];
  for (let page = 1; page <= 10; page++) {
    const payload = await gh(`${endpoint}?per_page=100&page=${page}${query ? `&${query}` : ''}`);
    const rows = key ? payload[key] : payload;
    assert.ok(Array.isArray(rows), 'Invalid paginated GitHub response');
    all.push(...rows);
    if (rows.length < 100 || (key && all.length < 1000 && all.length === payload.total_count)) return all;
  }
  throw new Error('GitHub evidence exceeded the pagination limit; no stage attempted');
}
async function active(id) {
  const reviews = await pages(`pulls/${id.pr}/reviews`);
  const pull = await gh(`pulls/${id.pr}`);
  if (hasIndependentReview(id, pull, reviews)) return 'independent review';
  // GitHub's protected default variables identify the original dispatcher, never an input.
  const confirmation = { acknowledgment: process.env.PREVIEW_SELF_REVIEWED_HEAD,
    actor: process.env.GITHUB_ACTOR, actorId: process.env.GITHUB_ACTOR_ID };
  const actor = acknowledgedAuthor(id, pull, confirmation);
  const collaborator = await gh(`collaborators/${encodeURIComponent(actor)}/permission`).catch(() => {
    throw new Error('Could not verify the PR author’s repository permissions; use independent review');
  });
  // Read both reviews and the PR again after obtaining access evidence.
  const currentReviews = await pages(`pulls/${id.pr}/reviews`);
  const currentPull = await gh(`pulls/${id.pr}`);
  return verifyReview(id, currentPull, currentReviews, { ...confirmation, collaborator });
}
async function priorRuns(id) {
  const runs = await pages('actions/workflows/npm-pr-preview.yml/runs', 'workflow_runs',
    'branch=main&event=workflow_dispatch');
  const label = `npm PR preview #${id.pr} ${id.head} stage`;
  assert.ok(runs.some(row => String(row.id) === id.run && row.display_title === label),
    'Could not find this exact protected dispatch in action run history');
  for (const row of runs.filter(run => run.display_title === label && String(run.id) !== id.run)) {
    const other = String(row.id);
    assert.match(other, decimal, 'Invalid historical run ID');
    const jobs = await pages(`actions/runs/${other}/jobs`, 'jobs', 'filter=all');
    // A queued protected job cannot run concurrently or precede this currently locked job.
    checkPriorJobs(jobs.filter(job => job.status !== 'queued' && job.status !== 'waiting'));
  }
}

function output(key, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}
/** Only an exact owner main push of the artifact request may enter the no-write lane. */
export function validateArtifactPush(event, env, commit, request) {
  assert.equal(env.GITHUB_EVENT_NAME, 'push');
  assert.equal(env.GITHUB_REPOSITORY, repository);
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(event.repository?.full_name, repository);
  assert.equal(String(event.repository?.id), env.GITHUB_REPOSITORY_ID);
  assert.equal(String(event.repository?.owner?.id), env.GITHUB_REPOSITORY_OWNER_ID);
  assert.equal(String(event.sender?.id), env.GITHUB_REPOSITORY_OWNER_ID);
  assert.equal(env.GITHUB_ACTOR_ID, env.GITHUB_REPOSITORY_OWNER_ID);
  assert.equal(event.ref, env.GITHUB_REF);
  assert.equal(event.forced, false);
  assert.equal(event.deleted, false);
  assert.match(event.before, sha);
  assert.match(env.GITHUB_SHA, sha);
  assert.equal(event.after, env.GITHUB_SHA);
  assert.equal(commit.sha, env.GITHUB_SHA);
  assert.deepEqual(commit.parents.map(parent => parent.sha), [event.before]);
  assert.equal(commit.files?.length, 1);
  assert.equal(commit.files[0].filename, pushRequestPath);
  assert.ok(['added', 'modified'].includes(commit.files[0].status));
  assert.deepEqual(Object.keys(request).sort(), ['head', 'pr']);
  assert.match(request.pr, decimal);
  assert.match(request.head, sha);
  assert.equal(event.head_commit?.message?.split('\n')[0],
    'chore: prepare artifact for npm beta #' + request.pr + ' ' + request.head);
  return request;
}

async function main() {
  const [mode, target] = process.argv.slice(2);
  const e = process.env;
  assert.equal(e.GITHUB_REPOSITORY, repository);
  assert.equal(e.GITHUB_REF, 'refs/heads/main', 'Preview must be dispatched on refs/heads/main');
  assert.ok(['workflow_dispatch', 'push'].includes(e.GITHUB_EVENT_NAME));
  assert.equal(e.GITHUB_RUN_ATTEMPT, '1', 'Re-runs are disabled; create a new reviewed dispatch');
  if (e.GITHUB_EVENT_NAME === 'push' && mode === 'gate') {
    assert.match(e.GITHUB_SHA, sha);
    const request = validateArtifactPush(JSON.parse(regular(e.GITHUB_EVENT_PATH, 256 * 1024)), e,
      await gh('commits/' + e.GITHUB_SHA), JSON.parse(regular(pushRequestPath, 2048)));
    e.PREVIEW_PR = request.pr;
    e.PREVIEW_HEAD = request.head;
    e.PREVIEW_MODE = 'artifact';
    e.PREVIEW_SELF_REVIEWED_HEAD = request.head;
  }
  if (e.GITHUB_EVENT_NAME === 'push') {
    assert.equal(e.PREVIEW_MODE, 'artifact');
    assert.notEqual(mode, 'stage');
  }
  const id = identity({ pr: e.PREVIEW_PR, head: e.PREVIEW_HEAD, main: e.GITHUB_SHA, run: e.GITHUB_RUN_ID });
  assert.ok(['artifact', 'stage'].includes(e.PREVIEW_MODE), 'Incorrect dispatch mode');
  const folder = target && resolve(target);
  if (mode === 'gate') {
    const review = await active(id);
    if (e.GITHUB_STEP_SUMMARY) appendFileSync(e.GITHUB_STEP_SUMMARY, `### PR review verified: ${review}\n`);
    output('pr', id.pr); output('head', id.head); output('version', id.version); output('tag', id.tag);
    output('mode', e.PREVIEW_MODE);
    output('self', e.PREVIEW_SELF_REVIEWED_HEAD === id.head ? id.head : '');
  } else if (mode === 'prepare') {
    assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: folder, encoding: 'utf8' }).trim(), id.head,
      'Checked-out PR head changed');
    const path = join(folder, 'package.json');
    const manifest = JSON.parse(regular(path, 256 * 1024).toString('utf8'));
    assert.equal(manifest.name, id.name, 'Not a chvm package');
    manifest.version = id.version;
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
  } else if (mode === 'seal') {
    assert.deepEqual(readdirSync(folder), [archive], 'Expected one raw preview archive');
    const integrity = inspect(regular(join(folder, archive), MAX_COMPRESSED), id);
    writeFileSync(join(folder, descriptor), `${JSON.stringify({ ...id, integrity }, null, 2)}\n`, { flag: 'wx' });
    output('integrity', integrity);
  } else if (mode === 'inspect' || mode === 'rehearse' || mode === 'stage') {
    const bytes = verify(id, folder, e.PREVIEW_INTEGRITY, mode === 'inspect' ? 'success' : e.PREVIEW_SMOKE);
    const metadata = { ...id, integrity: e.PREVIEW_INTEGRITY };
    if (mode === 'inspect') return console.log(JSON.stringify(metadata));
    const npm = realpathSync(e.PREVIEW_NPM_CLI);
    assert.match(npm.replaceAll('\\', '/'), /\/npm\/bin\/npm-cli\.js$/, 'Expected pinned npm CLI path');
    const scratch = mkdtempSync(join(tmpdir(), 'chvm-npm-stage-'));
    try {
      const config = join(scratch, 'empty-user.npmrc');
      const globalConfig = join(scratch, 'empty-global.npmrc');
      const path = join(scratch, archive);
      writeFileSync(config, '', { flag: 'wx', mode: 0o600 });
      writeFileSync(globalConfig, '', { flag: 'wx', mode: 0o600 });
      writeFileSync(path, bytes, { flag: 'wx', mode: 0o400 });
      const env = {
        HOME: scratch, PATH: e.PATH, CI: 'true',
        GITHUB_ACTIONS: e.GITHUB_ACTIONS, GITHUB_RUN_ID: id.run,
        GITHUB_RUN_ATTEMPT: '1', GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_REPOSITORY: repository, GITHUB_SHA: id.main, GITHUB_REF: 'refs/heads/main',
        GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_WORKFLOW_REF: e.GITHUB_WORKFLOW_REF,
        GITHUB_REPOSITORY_ID: e.GITHUB_REPOSITORY_ID, GITHUB_REPOSITORY_OWNER_ID: e.GITHUB_REPOSITORY_OWNER_ID,
        RUNNER_ENVIRONMENT: e.RUNNER_ENVIRONMENT,
        ...(mode === 'stage' ? {
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: e.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
          ACTIONS_ID_TOKEN_REQUEST_URL: e.ACTIONS_ID_TOKEN_REQUEST_URL,
        } : {}),
      };
      if (mode === 'stage') {
        assert.equal(e.PREVIEW_MODE, 'stage');
        assert.equal(e.PREVIEW_ENABLED, 'true', 'Protected npm staging is not configured');
        assert.ok(env.ACTIONS_ID_TOKEN_REQUEST_TOKEN && env.ACTIONS_ID_TOKEN_REQUEST_URL, 'Missing npm OIDC authorization');
        await priorRuns(id);
        await checkRegistry(id, await get(`${npmRegistry}/chvm`));
      } else {
        assert.ok(!e.ACTIONS_ID_TOKEN_REQUEST_TOKEN, 'Read-only rehearsal must not receive an OIDC token');
      }
      // Read the active open reviewed head last, immediately before invoking npm.
      await active(id);
      const args = [npm, 'stage', 'publish', path, '--tag', id.tag, '--ignore-scripts',
        '--registry', npmRegistry, '--userconfig', config, '--globalconfig', globalConfig, '--json',
        '--fetch-retries=0', '--fetch-timeout=30000'];
      if (mode === 'rehearse') args.push('--dry-run', '--offline');
      const json = JSON.parse(execFileSync(process.execPath, args, { cwd: scratch, env, encoding: 'utf8', timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'] }));
      const result = json.chvm ?? json;
      assert.equal(result.name, id.name, 'npm returned another package name');
      assert.equal(result.version, id.version, 'npm returned another package version');
      assert.equal(result.integrity, metadata.integrity, 'npm returned different package integrity');
      if (mode === 'stage') assert.match(result.stageId ?? '', /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, 'Missing npm staging receipt; inspect npm, do not retry');
      if (e.GITHUB_STEP_SUMMARY) appendFileSync(e.GITHUB_STEP_SUMMARY,
        `### ${mode === 'stage' ? 'Awaiting npm maintainer approval' : 'Read-only preview verified'}\n\n` +
        `- PR: #${id.pr} at \`${id.head}\`\n- Version: \`${id.version}\`\n- Exact npm tag: \`${id.tag}\`\n` +
        `- SHA-512: \`${metadata.integrity}\`\n` + (result.stageId ? `- Stage ID: \`${result.stageId}\`\n` : ''));
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  } else throw new Error('Unknown npm preview operation');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    // Never serialize subprocess stdout/headers/config in logs.
    console.error(error?.status !== undefined ? 'npm preview command failed; inspect the workflow or pending npm stages; do not retry blindly' : error.message.split('\n')[0]);
    process.exitCode = 1;
  });
}
