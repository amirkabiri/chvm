import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { gzipSync, gunzipSync } from 'node:zlib';
import { identity, inspect, verify, verifyReview, checkRegistry, checkPriorJobs } from './preview.mjs';

const id = identity({ pr: '254', head: 'e'.repeat(40), main: 'f'.repeat(40), run: '321' });
const repo = 'amirkabiri/chvm';
const pull = { number: 254, draft: false, state: 'open', user: { id: 10 },
  base: { ref: 'main', repo: { full_name: repo } }, head: { sha: id.head, repo: {} } };
const approved = { state: 'APPROVED', commit_id: id.head, author_association: 'OWNER', user: { id: 12 } };
const packument = { name: 'chvm', 'dist-tags': { latest: '1.12.1' }, versions: {} };

test('identity accepts only an exact PR and head, using distinct immutable SemVer and tag', () => {
  for (const pr of ['0', '0001', '-2', '2;exit', '1\n', '2.5', '1'.repeat(16)]) {
    assert.throws(() => identity({ ...id, pr }), /positive PR/);
  }
  for (const head of ['e'.repeat(7), 'F'.repeat(40), `${id.head}\n`]) {
    assert.throws(() => identity({ ...id, head }), /full lowercase/);
  }
  assert.equal(id.tag, `pr-254-g${id.head}`);
  assert.equal(id.version, `1.12.1-beta.pr254.g${id.head}`);
  const newer = identity({ ...id, head: '1'.repeat(40), main: 'c'.repeat(40) });
  assert.notEqual(newer.tag, id.tag);
  assert.notEqual(newer.version, id.version);
  assert.equal(identity({ ...id, main: 'a'.repeat(40) }).version, id.version);
});

test('review requires an active approved exact head and rejects stale, dismissed or fake approvals', () => {
  for (const wrong of [{ state: 'closed' }, { draft: true }, { head: { ...pull.head, sha: id.main } },
    { base: { ...pull.base, ref: 'dev' } }]) {
    assert.throws(() => verifyReview(id, { ...pull, ...wrong }, [approved]));
  }
  assert.throws(() => verifyReview(id, pull, [{ ...approved, commit_id: id.main }]), /No repository reviewer/);
  assert.throws(() => verifyReview(id, pull, [{ ...approved, author_association: 'CONTRIBUTOR' }]));
  assert.throws(() => verifyReview(id, pull, [{ ...approved, user: { id: 10 } }]));
  assert.throws(() => verifyReview(id, pull, [approved, { ...approved, state: 'DISMISSED' }]));
  assert.throws(() => verifyReview(id, pull, [approved, { ...approved, state: 'CHANGES_REQUESTED' }]));
  verifyReview(id, pull, [approved, { ...approved, state: 'COMMENTED' }]);
});

const maintainer = { id: 10, login: 'workshop-maintainer', type: 'User' };
const ownPull = { ...pull, user: maintainer, head: { sha: id.head, repo: { full_name: repo } } };
const self = { acknowledgment: id.head, actor: maintainer.login, actorId: String(maintainer.id),
  collaborator: { permission: 'write', role_name: 'maintain', user: maintainer } };

test('only a verified same-repository author can explicitly acknowledge the exact reviewed head', () => {
  for (const permission of ['write', 'admin']) {
    assert.equal(verifyReview(id, ownPull, [], { ...self, collaborator: { ...self.collaborator, permission } }),
      'maintainer exact-head acknowledgment');
  }
  for (const bad of [{ acknowledgment: id.main }, { acknowledgment: '' }, { actorId: '11' },
    { actor: 'other' }, { actor: 'path/escape' }, { collaborator: null },
    { collaborator: { ...self.collaborator, permission: 'read' } },
    { collaborator: { ...self.collaborator, permission: 'none' } },
    { collaborator: { ...self.collaborator, user: { ...maintainer, id: 11 } } },
    { collaborator: { ...self.collaborator, user: { ...maintainer, login: 'other' } } }]) {
    assert.throws(() => verifyReview(id, ownPull, [], { ...self, ...bad }));
  }
  for (const bad of [{ head: { ...ownPull.head, repo: { full_name: 'someone/chvm' } } },
    { head: { ...ownPull.head, sha: id.main } }, { user: { ...maintainer, type: 'Bot' } }]) {
    assert.throws(() => verifyReview(id, { ...ownPull, ...bad }, [], self));
  }
  assert.throws(() => verifyReview(id, ownPull, [{ ...approved, state: 'CHANGES_REQUESTED' }], self),
    /still requests changes/);
  assert.equal(verifyReview(id, pull, [approved]), 'independent review');
});

test('the production dispatch gate checks permission and rechecks freshness; missing evidence cannot opt in', t => {
  const root = mkdtempSync(join(tmpdir(), 'chvm-preview-self-gate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entry = fileURLToPath(new URL('preview.mjs', import.meta.url));
  const summary = join(root, 'summary');
  const api = `import assert from 'node:assert/strict';
const path = '/repos/amirkabiri/chvm/';
let seen = false;
globalThis.fetch = async (url, options) => {
  const {origin, pathname} = new URL(url);
  assert.equal(origin, 'https://api.github.com');
  assert.equal(options.headers.Authorization, 'Bearer offline-fixture');
  if (pathname === path + 'pulls/254/reviews') {
    const blocked = seen && process.env.FIXTURE === 'new-block';
    return Response.json(blocked ? [${JSON.stringify({ ...approved, state: 'CHANGES_REQUESTED' })}] : []);
  }
  if (pathname === path + 'pulls/254') {
    if (seen && process.env.FIXTURE === 'new-head') return Response.json(${JSON.stringify({ ...ownPull, head: { ...ownPull.head, sha: id.main } })});
    return Response.json(${JSON.stringify(ownPull)});
  }
  if (pathname === path + 'collaborators/workshop-maintainer/permission') {
    assert.ok(!seen); seen = true;
    if (process.env.FIXTURE === 'unavailable') return new Response(null, { status: 403 });
    return Response.json(${JSON.stringify(self.collaborator)});
  }
  throw new Error('Unexpected request');
};`;
  const run = (variant, extra = {}) => execFileSync(process.execPath, ['--import',
    `data:text/javascript,${encodeURIComponent(api)}`, entry, 'gate'], { encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000, env: { PATH: process.env.PATH, GH_TOKEN: 'offline-fixture',
      GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
      GITHUB_ACTOR: self.actor, GITHUB_ACTOR_ID: self.actorId, GITHUB_RUN_ATTEMPT: '1',
      GITHUB_RUN_ID: id.run, GITHUB_SHA: id.main, GITHUB_STEP_SUMMARY: summary, PREVIEW_PR: id.pr,
      PREVIEW_HEAD: id.head, PREVIEW_MODE: 'artifact', PREVIEW_SELF_REVIEWED_HEAD: id.head,
      FIXTURE: variant, ...extra } });
  run('allowed');
  assert.match(readFileSync(summary, 'utf8'), /maintainer exact-head acknowledgment/);
  for (const [scenario, label] of [['new-head', /PR head changed/], ['new-block', /still requests changes/],
    ['unavailable', /Could not verify the PR author/]]) {
    assert.throws(() => run(scenario), error => error.status === 1 && label.test(error.stderr));
  }
  assert.throws(() => run('allowed', { GITHUB_RUN_ATTEMPT: '2' }), /Re-runs are disabled/);
  assert.throws(() => run('allowed', { GITHUB_REF: 'refs/heads/untrusted' }),
    error => error.status === 1 && error.stderr.includes('must be dispatched on refs/heads/main'));
});

function fixture(t, extra = {}) {
  const root = mkdtempSync(join(tmpdir(), 'chvm-preview-tests-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const proposal = join(root, 'proposal');
  const artifact = join(root, 'artifact');
  mkdirSync(proposal);
  mkdirSync(join(proposal, 'dist'));
  mkdirSync(artifact);
  const contents = { name: 'chvm', version: id.version, repository: { url: `https://github.com/${repo}.git` },
    bin: { chvm: './dist/cli.cjs' }, files: ['dist/cli.cjs', 'CHANGELOG.md'], ...extra };
  writeFileSync(join(proposal, 'package.json'), JSON.stringify(contents));
  for (const name of ['README.md', 'CHANGELOG.md', 'LICENSE', 'dist/cli.cjs']) {
    writeFileSync(join(proposal, name), 'minimal offline test fixture');
  }
  const json = JSON.parse(execFileSync('npm', ['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', artifact],
    { cwd: proposal, encoding: 'utf8' }));
  const bytes = readFileSync(join(artifact, json[0].filename));
  rmSync(join(artifact, json[0].filename));
  const integrity = json[0].integrity;
  writeFileSync(join(artifact, 'preview.tgz'), bytes);
  writeFileSync(join(artifact, 'preview.json'), JSON.stringify({ ...id, integrity }));
  return { artifact, bytes, integrity, root };
}

test('real npm-packed fixture is sealed and the verifier rejects tampered bytes or metadata before stage', t => {
  const { artifact, bytes, integrity } = fixture(t);
  assert.equal(inspect(bytes, id), integrity);
  assert.deepEqual(verify(id, artifact, integrity, 'success'), bytes);
  assert.throws(() => verify(id, artifact, integrity, 'skipped'), /smoke evidence/);
  assert.throws(() => verify(id, artifact, '', 'success'), /seal integrity/);
  const modified = Buffer.from(bytes);
  modified[4] ^= 1; // Change valid gzip header metadata without changing tar payload.
  writeFileSync(join(artifact, 'preview.tgz'), modified);
  assert.throws(() => verify(id, artifact, integrity, 'success'), /match the seal/);
  writeFileSync(join(artifact, 'preview.tgz'), bytes);
  for (const bad of [{ tag: 'latest' }, { run: '322' }, { pr: '255' }, { head: id.main }, { name: 'other' }]) {
    writeFileSync(join(artifact, 'preview.json'), JSON.stringify({ ...id, integrity, ...bad }));
    assert.throws(() => verify(id, artifact, integrity, 'success'), /descriptor mismatch/);
  }
  writeFileSync(join(artifact, 'preview.json'), JSON.stringify({ ...id, integrity }));
  if (process.platform !== 'win32') {
    rmSync(join(artifact, 'preview.tgz'));
    const outside = join(artifact, '..', 'outside');
    writeFileSync(outside, bytes);
    symlinkSync(outside, join(artifact, 'preview.tgz'));
    assert.throws(() => verify(id, artifact, integrity, 'success'), /Invalid preview input file/);
  }
});

test('npm reads a top-level tag before --tag: fail closed on tag/latest or publishConfig', t => {
  assert.throws(() => inspect(fixture(t, { tag: 'latest' }).bytes, id), /field: tag/);
  assert.throws(() => inspect(fixture(t, { publishConfig: { registry: 'https://example.invalid' } }).bytes, id), /publishConfig/);
  assert.throws(() => inspect(fixture(t, { scripts: { postinstall: 'node unexpected' } }).bytes, id), /lifecycle scripts/);
  assert.throws(() => inspect(fixture(t, { name: 'not-chvm' }).bytes, id), /Wrong npm package name/);
  assert.throws(() => inspect(fixture(t, { version: '1.2.3' }).bytes, id), /Wrong npm package version/);
});

test('reject archive indirection and unrecognized paths without extracting', t => {
  const { bytes } = fixture(t);
  const tar = gunzipSync(bytes);
  for (const type of ['x', '1', '2']) {
    const changed = Buffer.from(tar);
    changed.write(type, 156);
    assert.throws(() => inspect(gzipSync(changed), id), /regular tar/);
  }
  const changed = Buffer.from(tar);
  changed.write('X', 345);
  assert.throws(() => inspect(gzipSync(changed), id), /name prefix/);
});

test('published duplicate or unexpected stable tag fails closed; prior possible stage never retries', () => {
  checkRegistry(id, packument);
  assert.throws(() => checkRegistry(id, { ...packument, versions: { [id.version]: {} } }), /already published/);
  assert.throws(() => checkRegistry(id, { ...packument, 'dist-tags': { latest: '1.12.1', [id.tag]: id.version } }), /already published/);
  assert.throws(() => checkRegistry(id, { ...packument, 'dist-tags': { latest: id.version } }), /stable latest/);
  assert.throws(() => checkPriorJobs(null), /Missing previous/);
  const step = conclusion => ({ name: 'Send the exact archive to npm staging', conclusion });
  for (const conclusion of ['failure', 'cancelled', 'success', null]) {
    assert.throws(() => checkPriorJobs([{ name: 'Protected npm staging', steps: [step(conclusion)] }]), /do not retry/);
  }
  checkPriorJobs([{ name: 'Protected npm staging', steps: [step('skipped')] },
    { name: 'Protected npm staging', conclusion: 'skipped' }]);
});

test('real npm stage dry-run consumes the same bytes, with an explicit non-latest tag and no registry mutation', t => {
  if (process.env.PREVIEW_NPM_INTEGRATION !== '1') return t.skip('Run explicitly with npm 11.21.3');
  assert.equal(execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim(), '11.21.3');
  const { artifact, integrity, root } = fixture(t);
  const userconfig = join(root, 'user.npmrc');
  const globalconfig = join(root, 'global.npmrc');
  writeFileSync(userconfig, '');
  writeFileSync(globalconfig, '');
  const out = execFileSync('npm', ['stage', 'publish', join(artifact, 'preview.tgz'), '--dry-run',
    '--offline', '--ignore-scripts', '--tag', id.tag, '--json', '--registry', 'https://registry.npmjs.org',
    '--userconfig', userconfig, '--globalconfig', globalconfig],
    { cwd: root, encoding: 'utf8', env: { HOME: root, PATH: process.env.PATH } });
  const payload = JSON.parse(out);
  const result = payload.chvm ?? payload;
  assert.equal(result.name, 'chvm');
  assert.equal(result.version, id.version);
  assert.equal(result.integrity, integrity);
  assert.equal(result.stageId, undefined);
});

test('an owner main push may only request an artifact for the exact reviewed head', async () => {
  const { validateArtifactPush } = await import('./preview.mjs');
  const pr = '316', head = 'a'.repeat(40), before = 'b'.repeat(40), after = 'c'.repeat(40);
  const env = {GITHUB_EVENT_NAME:'push', GITHUB_REPOSITORY:'amirkabiri/chvm', GITHUB_REF:'refs/heads/main', GITHUB_REPOSITORY_ID:'12', GITHUB_REPOSITORY_OWNER_ID:'4', GITHUB_ACTOR_ID:'4', GITHUB_SHA:after};
  const event = {repository:{full_name:'amirkabiri/chvm',id:12,owner:{id:4}},sender:{id:4},ref:env.GITHUB_REF,before,after,forced:false,deleted:false,head_commit:{message:'chore: prepare artifact for npm beta #' + pr + ' ' + head}};
  const commit = {sha:after,parents:[{sha:before}],files:[{filename:'.github/npm-preview-build-request.json',status:'added'}]};
  assert.deepEqual(validateArtifactPush(event,env,commit,{pr,head}),{pr,head});
  assert.throws(()=>validateArtifactPush(event,env,commit,{pr,head,mode:'stage'}));
  assert.throws(()=>validateArtifactPush({...event,sender:{id:5}},env,commit,{pr,head}));
  assert.throws(()=>validateArtifactPush(event,env,{...commit,files:[...commit.files,{filename:'package.json'}]},{pr,head}));
});
