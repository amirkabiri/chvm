import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identity } from './preview.mjs';
import { reconcile } from './beta-reconcile.mjs';

const id = identity({ pr: '316', head: 'a'.repeat(40), main: 'b'.repeat(40), run: '12345' });
const sri = 'sha512-' + 'A'.repeat(86) + '==';
const stable = '1.16.3';
const sealed = Buffer.from('exact synthetic bytes');
const registry = 'https://registry.npmjs.org';
const tarball = registry + '/chvm/-/chvm-' + id.version + '.tgz';
const paths = [registry + '/-/package/chvm/dist-tags', registry + '/chvm/' + id.version, tarball];
const meta = { name: 'chvm', version: id.version, dist: { integrity: sri, tarball } };

function fixture({ tags = { latest: stable, [id.tag]: id.version }, version = meta, bytes = sealed } = {}) {
  const requested = [];
  const f = (url, options) => {
    assert.ok(paths.includes(url));
    assert.equal(options.method, 'GET');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.ok(!Object.keys(options.headers).some(x => x.toLowerCase() === 'authorization'));
    requested.push(url);
    if (url === paths[0]) return Response.json(tags);
    if (url === paths[1]) return version ? Response.json(version) : new Response(null, { status: 404 });
    return bytes ? new Response(bytes) : new Response(null, { status: 404 });
  };
  return { requested, run: () => reconcile(id, sri, stable, sealed, f) };
}

test('matches exact public metadata, immutable tag, stable latest, and actual tarball bytes using GET only', async () => {
  const f = fixture();
  assert.equal((await f.run()).state, 'verified');
  assert.deepEqual(f.requested, paths);
});

test('treats lagging version, tag, or tarball as pending instead of proof of rejection', async () => {
  for (const f of [fixture({ version: null }), fixture({ tags: { latest: stable } }), fixture({ bytes: null })])
    assert.equal((await f.run()).state, 'visibility-pending');
});

test('rejects substituted URLs, integrity, tags, stable latest, bytes, and oversize responses', async () => {
  for (const f of [
    fixture({ version: { ...meta, dist: { ...meta.dist, tarball: registry + '/other' } } }),
    fixture({ version: { ...meta, dist: { ...meta.dist, integrity: 'wrong' } } }),
    fixture({ tags: { latest: stable, [id.tag]: 'wrong' } }),
    fixture({ tags: { latest: '1.16.4', [id.tag]: id.version } }),
    fixture({ bytes: Buffer.alloc(sealed.length) }),
    fixture({ bytes: Buffer.alloc(sealed.length + 1) }),
  ]) await assert.rejects(f.run());
});
