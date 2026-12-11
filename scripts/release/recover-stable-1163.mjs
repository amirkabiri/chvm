import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const repo = 'amirkabiri/chvm';
const registry = 'https://registry.npmjs.org';
const version = '1.16.3';
const tag = 'v' + version;
const prior = '1.16.2';
const sourceSha = 'af2fc6e5b104d3dbdac909dbe70099f1553b06f8';
const tagSha = '6bbe0bba2cebbfbf49a97c40a778e9009095141a';
const sourceRun = '48783329810';
const artifactId = '16521198767';
const integrity = 'sha512-zeglfZTq7TST0JtKZYKNfdpLDMqo+aFwVJtTT+i9d6h1XSSmI1mUcPlXwGY0wq8cTJv6QBLQH5loexzod+A41g==';
const manifestPath = '.github/npm-stable-1163-recovery.json';
const finalizePath = '.github/npm-stable-1163-finalize.json';
const hex = /^[a-f0-9]{40}$/;
const request = { version, tagSha, sourceSha, sourceRun, artifactId, integrity };

export function validateRecovery(event, env, commit, manifest, tagRef, finalize = false) {
  assert.equal(env.GITHUB_REPOSITORY, repo);
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(env.GITHUB_EVENT_NAME, 'push');
  assert.equal(env.GITHUB_RUN_ATTEMPT, '1');
  assert.equal(event.repository?.full_name, repo);
  assert.equal(String(event.repository?.id), env.GITHUB_REPOSITORY_ID);
  assert.equal(String(event.repository?.owner?.id), env.GITHUB_REPOSITORY_OWNER_ID);
  assert.equal(String(event.sender?.id), env.GITHUB_REPOSITORY_OWNER_ID);
  assert.equal(env.GITHUB_ACTOR_ID, env.GITHUB_REPOSITORY_OWNER_ID);
  assert.equal(event.ref, env.GITHUB_REF);
  assert.equal(event.forced, false);
  assert.equal(event.deleted, false);
  assert.match(event.before, hex);
  assert.match(env.GITHUB_SHA, hex);
  assert.equal(event.after, env.GITHUB_SHA);
  assert.equal(commit.sha, env.GITHUB_SHA);
  assert.deepEqual(commit.parents.map(p => p.sha), [event.before]);
  assert.equal(commit.files?.length, 1);
  assert.equal(commit.files[0].filename, finalize ? finalizePath : manifestPath);
  assert.equal(commit.files[0].status, 'added');
  assert.deepEqual(manifest, request);
  assert.equal(tagRef.ref, 'refs/tags/' + tag);
  assert.equal(tagRef.object.type, 'commit');
  assert.equal(tagRef.object.sha, tagSha);
}

export function registryState(pack) {
  assert.equal(pack.name, 'chvm');
  const newest = pack['dist-tags']?.latest;
  const found = pack.versions?.[version];
  if (found) {
    assert.equal(found.dist?.integrity, integrity, 'Stable version is already occupied by different bytes');
    assert.equal(newest, version, 'Do not change a different existing stable tag');
    return 'exact';
  }
  assert.equal(newest, prior, 'Stable latest changed; stop recovery');
  return 'absent';
}

function regular(path, max) {
  const s = lstatSync(path);
  assert.ok(s.isFile() && s.nlink === 1 && s.size > 0 && s.size <= max);
  return readFileSync(path);
}

function checkedTar(folder) {
  const d = JSON.parse(regular(join(folder, 'descriptor.json'), 16_384));
  assert.equal(d.sourceSha, sourceSha);
  assert.equal(d.version, version);
  assert.equal(d.tag, tag);
  assert.equal(d.integrity, integrity);
  const bytes = regular(join(folder, 'release-candidate.tgz'), 4 * 1024 * 1024);
  assert.equal('sha512-' + createHash('sha512').update(bytes).digest('base64'), integrity);
  return bytes;
}

async function get(url, token) {
  const headers = { Accept: 'application/json', 'Cache-Control': 'no-cache', 'User-Agent': 'chvm-stable-recovery' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const x = await fetch(url, { redirect: 'error', headers, signal: AbortSignal.timeout(12_000) });
  assert.equal(x.status, 200, 'Verification endpoint refused recovery');
  return x.json();
}

async function verifyAndExtract(folder, bytes, env) {
  const meta = await get(registry + '/chvm/' + version);
  assert.equal(meta.dist.integrity, integrity);
  assert.equal(meta.dist.tarball, registry + '/chvm/-/chvm-' + version + '.tgz');
  const response = await fetch(meta.dist.tarball, { redirect: 'error', signal: AbortSignal.timeout(12_000) });
  assert.equal(response.status, 200);
  assert.ok(Buffer.from(await response.arrayBuffer()).equals(bytes), 'Public stable bytes differ');
  const output = resolve(env.RECOVERY_OUTPUT_DIR);
  const members = ['dist/cli.cjs','CHANGELOG.md','package.json','README.md'];
  for (const name of members) {
    const b = execFileSync('tar', ['-xOf', join(folder, 'release-candidate.tgz'), 'package/' + name], { maxBuffer: 4 * 1024 * 1024 });
    const file = name.split('/').at(-1);
    writeFileSync(join(output, file), b, { flag: 'wx' });
  }
  appendFileSync(env.GITHUB_OUTPUT, 'verified=true\n');
  console.log('Public registry tarball matches the original 1.16.3 sealed bytes.');
}

async function main() {
  const env = process.env, [mode, folder] = process.argv.slice(2);
  assert.ok(['rehearse', 'publish', 'finalize'].includes(mode));
  const finalize = mode === 'finalize';
  const event = JSON.parse(regular(env.GITHUB_EVENT_PATH, 256 * 1024));
  assert.match(env.GITHUB_SHA ?? '', hex);
  assert.ok(env.GH_TOKEN);
  const gh = path => get('https://api.github.com/repos/' + repo + '/' + path, env.GH_TOKEN);
  const [commit, ref, run, a] = await Promise.all([
    gh('commits/' + env.GITHUB_SHA), gh('git/ref/tags/' + tag), gh('actions/runs/' + sourceRun),
    gh('actions/runs/' + sourceRun + '/artifacts?per_page=100'),
  ]);
  validateRecovery(event, env, commit, JSON.parse(regular(finalize ? finalizePath : manifestPath, 2048)), ref, finalize);
  assert.equal(String(run.id), sourceRun);
  assert.equal(run.head_sha, sourceSha);
  assert.equal(run.path, '.github/workflows/release.yml');
  assert.equal(run.conclusion, 'failure');
  const sealed = a.artifacts.filter(x => String(x.id) === artifactId && x.name === 'shadow-release-candidate' && !x.expired);
  assert.equal(sealed.length, 1);
  const bytes = checkedTar(resolve(folder));
  if (finalize) {
    assert.ok(!env.ACTIONS_ID_TOKEN_REQUEST_TOKEN && !env.ACTIONS_ID_TOKEN_REQUEST_URL, 'Finalization must not have npm OIDC');
    assert.equal(registryState(await get(registry + '/chvm')), 'exact', 'Exact public stable artifact is required');
    await verifyAndExtract(folder, bytes, env);
    return;
  }
  const dry = mode === 'rehearse';
  const cli = env.RECOVERY_NPM_CLI;
  assert.match(cli ?? '', /\/npm\/bin\/npm-cli\.js$/);
  const temp = mkdtempSync(join(tmpdir(), 'chvm-stable-recovery-'));
  try {
    const tar = join(temp, 'release-candidate.tgz'), user = join(temp, 'user.npmrc'), global = join(temp, 'global.npmrc');
    writeFileSync(tar, bytes, { flag: 'wx', mode: 0o400 });
    for (const f of [user, global]) writeFileSync(f, '', { flag: 'wx', mode: 0o600 });
    const child = { HOME: temp, PATH: env.PATH, CI: 'true' };
    for (const k of ['GITHUB_ACTIONS','GITHUB_RUN_ID','GITHUB_RUN_ATTEMPT','GITHUB_SERVER_URL','GITHUB_REPOSITORY','GITHUB_SHA','GITHUB_REF','GITHUB_EVENT_NAME','GITHUB_WORKFLOW_REF','GITHUB_REPOSITORY_ID','GITHUB_REPOSITORY_OWNER_ID','RUNNER_ENVIRONMENT'])
      if (env[k]) child[k] = env[k];
    if (!dry) {
      assert.equal(env.GITHUB_WORKFLOW_REF, repo + '/.github/workflows/release.yml@refs/heads/main');
      assert.ok(env.ACTIONS_ID_TOKEN_REQUEST_TOKEN && env.ACTIONS_ID_TOKEN_REQUEST_URL);
      for (const k of ['ACTIONS_ID_TOKEN_REQUEST_TOKEN','ACTIONS_ID_TOKEN_REQUEST_URL']) child[k] = env[k];
    } else {
      assert.ok(!env.ACTIONS_ID_TOKEN_REQUEST_TOKEN);
    }
    let state = registryState(await get(registry + '/chvm'));
    if (dry || state === 'absent') {
      const args = [cli, 'publish', tar, '--ignore-scripts', '--provenance', '--access', 'public', '--tag', dry ? 'rehearsal' : 'latest',
        '--registry', registry, '--userconfig', user, '--globalconfig', global, '--json'];
      if (dry) args.push('--dry-run', '--offline');
      let raw;
      try {
        raw = execFileSync(process.execPath, args, { cwd: temp, env: child, timeout: 180_000, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] });
      } catch (error) {
        const body = String(error.stderr ?? '') + '\n' + String(error.stdout ?? '');
        const known = /TLOG_CREATE_ENTRY_ERROR|unexpected result from transparency log/.test(body) ? 'transparency log failed' : 'npm failed';
        throw new Error(known + '; recheck exact registry state, do not blindly repeat');
      }
      const report = JSON.parse(raw);
      const ret = report.chvm ?? report;
      assert.equal(ret.version, version);
      assert.equal(ret.integrity, integrity);
      console.log(dry ? 'Exact stable candidate passed the offline npm rehearsal.' : 'npm acknowledged the exact stable candidate.');
    }
    if (dry) return;
    for (let attempt = 0; state !== 'exact' && attempt < 55; attempt++) {
      state = registryState(await get(registry + '/chvm'));
      if (state !== 'exact') await new Promise(r => setTimeout(r, 3000));
    }
    assert.equal(state, 'exact', 'Exact registry result pending; do not republish');
    await verifyAndExtract(folder, bytes, env);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  main().catch(error => { console.error(String(error.message).split('\n')[0]); process.exitCode = 1; });
