import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { identity, verify } from './preview.mjs';

const registry = 'https://registry.npmjs.org';
const maxJson = 2 * 1024 * 1024;

async function readBounded(response, max) {
  assert.ok(response.body, 'Missing public registry response body');
  const reader = response.body.getReader();
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(parts, size);
      size += value.byteLength;
      assert.ok(size <= max, 'Public registry response is larger than expected');
      parts.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function reconcile(id, integrity, stable, sealed, fetchImpl = fetch) {
  assert.match(stable, /^\d+\.\d+\.\d+$/, 'Expected the stable latest recorded before publishing');
  const current = identity(id);
  const prefix = registry + '/chvm/';
  const versionPath = prefix + current.version;
  const archive = prefix + '-/chvm-' + current.version + '.tgz';
  const get = url => fetchImpl(url, {
    method: 'GET', redirect: 'error', credentials: 'omit',
    headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(12_000),
  });
  const json = async response => JSON.parse((await readBounded(response, maxJson)).toString('utf8'));
  const [tagsResponse, versionResponse] = await Promise.all([
    get(registry + '/-/package/chvm/dist-tags'), get(versionPath),
  ]);
  assert.equal(tagsResponse.status, 200, 'Could not read public npm tags');
  assert.ok([200, 404].includes(versionResponse.status), 'Could not read exact public npm version');
  const tags = await json(tagsResponse);
  assert.equal(tags.latest, stable, 'Stable latest differs from the recorded release baseline');
  if (Object.hasOwn(tags, current.tag)) {
    assert.equal(tags[current.tag], current.version, 'Public tag points to another version');
  }
  const report = { version: current.version, tag: current.tag, integrity, latest: stable };
  if (versionResponse.status === 404) return { ...report, state: 'visibility-pending' };
  const meta = await json(versionResponse);
  assert.equal(meta.name, current.name, 'Wrong public package name');
  assert.equal(meta.version, current.version, 'Wrong public package version');
  assert.equal(meta.dist?.integrity, integrity, 'Public registry integrity does not match');
  assert.equal(meta.dist?.tarball, archive, 'Unexpected public tarball URL');
  if (!Object.hasOwn(tags, current.tag)) return { ...report, state: 'visibility-pending' };
  const published = await get(archive);
  if (published.status === 404) return { ...report, state: 'visibility-pending' };
  assert.equal(published.status, 200, 'Could not read exact public npm tarball');
  const bytes = await readBounded(published, sealed.length);
  assert.ok(bytes.equals(sealed), 'Public npm tarball differs from the verified archive');
  return { ...report, state: 'verified' };
}

async function main() {
  const args = process.argv.slice(2);
  assert.equal(args.length, 7,
    'Usage: node beta-reconcile.mjs <verified-folder> <pr> <head> <source-commit> <source-run> <sha512-integrity> <stable-latest>');
  const [folder, pr, head, main, run, integrity, stable] = args;
  const id = identity({ pr, head, main, run });
  const sealed = verify(id, resolve(folder), integrity, 'success');
  const result = await reconcile(id, integrity, stable, sealed);
  console.log(JSON.stringify(result));
  if (result.state !== 'verified') process.exitCode = 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error('Read-only reconciliation failed: ' + (error.code === 'ERR_ASSERTION'
      ? error.message.split('\n')[0] : 'could not check the exact artifact or public registry'));
    process.exitCode = 1;
  });
}
