import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
