import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recordRelease } from './sentry-release-record.mjs';

const integrity = 'sha512-' + 'x'.repeat(86) + '==';
const input = { org: 'fixture-org', project: 'fixture-project', token: 'fixture-token', version: '1.2.3', integrity };
const name = 'chvm@1.2.3';
const date = '2026-05-01T01:02:03Z';
const url = 'https://github.com/amirkabiri/chvm/releases/tag/v1.2.3';
const collection = 'https://us.sentry.io/api/0/organizations/fixture-org/releases/';
const detail = collection + 'chvm%401.2.3/';
const record = { version: name, projects: [{ slug: 'fixture-project' }], dateReleased: date };
const versioned = { version: name, url, dateReleased: date, projects: [input.project] };

function fixture(responses, { published = true, manifestIntegrity = integrity, githubAuth } = {}) {
  const calls = [];
  const run = async (destination, request) => {
    assert.equal(request.redirect, 'error');
    assert.ok(request.signal instanceof AbortSignal);
    const host = new URL(destination).host;
    if (host === 'api.github.com') {
      assert.equal(request.method, 'GET');
      assert.equal(request.headers.Authorization, githubAuth);
      assert.equal(destination, 'https://api.github.com/repos/amirkabiri/chvm/releases/tags/v1.2.3');
      return Response.json({ tag_name: 'v1.2.3', html_url: url, draft: !published, prerelease: false, published_at: date });
    }
    if (host === 'registry.npmjs.org') {
      assert.equal(request.method, 'GET');
      assert.equal(request.headers.Authorization, undefined);
      assert.equal(destination, 'https://registry.npmjs.org/chvm/1.2.3');
      return Response.json({ name: 'chvm', version: '1.2.3', dist: {
        integrity: manifestIntegrity, tarball: 'https://registry.npmjs.org/chvm/-/chvm-1.2.3.tgz',
      } });
    }
    assert.equal(request.headers.Authorization, 'Bearer fixture-token');
    calls.push([request.method, destination, request.body ? JSON.parse(request.body) : undefined]);
    const next = responses.shift();
    assert.ok(next, 'unexpected Sentry request');
    if (next === 'failure') throw new Error('fixture-token cannot leak');
    return Response.json(next.body ?? { private: 'fixture-token' }, { status: next.status ?? 200 });
  };
  return { calls, run };
}

test('create a missing release after public verification and read back the project', async () => {
  const f = fixture([{ status: 404 }, { status: 201 }, { body: record }]);
  assert.equal(await recordRelease(input, f.run), name);
  assert.deepEqual(f.calls, [['GET', detail, undefined], ['POST', collection, versioned], ['GET', detail, undefined]]);
});
test('existing already released records are not rewritten', async () => {
  const f = fixture([{ body: { ...record, dateReleased: '2026-05-02T01:02:03.123Z' } }]);
  assert.equal(await recordRelease(input, f.run), name);
  assert.deepEqual(f.calls, [['GET', detail, undefined]]);
});
test('an existing release is associated with the configured project if needed', async () => {
  const f = fixture([{ body: { ...record, projects: [] } }, { status: 208 }, { body: record }]);
  assert.equal(await recordRelease(input, f.run), name);
  assert.deepEqual(f.calls, [['GET', detail, undefined], ['POST', collection, versioned], ['GET', detail, undefined]]);
});
test('an already associated release with a null published date is finalized, then verified', async () => {
  const f = fixture([{ body: { ...record, dateReleased: null } }, {}, { body: record }]);
  assert.equal(await recordRelease(input, f.run), name);
  assert.deepEqual(f.calls, [['GET', detail, undefined], ['PUT', detail, { dateReleased: date }], ['GET', detail, undefined]]);
});
test('a candidate never contacts Sentry without a public release and exact npm integrity', async () => {
  for (const [options, reason] of [
    [{ published: false }, /public stable release/],
    [{ manifestIntegrity: integrity.replace('x', 'y') }, /expected release integrity/],
  ]) {
    const f = fixture([], options);
    await assert.rejects(recordRelease(input, f.run), reason);
    assert.deepEqual(f.calls, []);
  }
});
test('invalid version or organization fails before making any request', async () => {
  for (const override of [{ version: '1.2.3-beta.1' }, { org: 'fixture-org/other' }]) {
    await assert.rejects(recordRelease({ ...input, ...override }, () => assert.fail('unexpected request')));
  }
});
test('refuses a wrong release identity and does not accept a successful POST alone', async () => {
  const wrong = fixture([{ body: { ...record, version: 'chvm@9.9.9' } }]);
  await assert.rejects(recordRelease(input, wrong.run), /different release identifier/);
  assert.equal(wrong.calls.length, 1);
  const absent = fixture([{ status: 404 }, { status: 201 }, { body: { ...record, projects: [{ slug: 'other' }] } }]);
  await assert.rejects(recordRelease(input, absent.run), /configured project/);
  assert.equal(absent.calls.length, 3);
});
test('network and authorization errors omit tokens and server bodies', async () => {
  for (const [result, reason] of [
    ['failure', 'Sentry release lookup connection failed.'],
    [{ status: 403 }, 'Sentry release lookup failed (HTTP 403).'],
  ]) {
    const f = fixture([result]);
    await assert.rejects(recordRelease(input, f.run), e => e.message === reason && !e.message.includes(input.token));
  }
});
test('GitHub read token is confined to GitHub and is never sent with the npm or Sentry request', async () => {
  const f = fixture([{ body: record }], { githubAuth: 'Bearer fixture-github-read' });
  assert.equal(await recordRelease({ ...input, githubToken: 'fixture-github-read' }, f.run), name);
  assert.deepEqual(f.calls, [['GET', detail, undefined]]);
});
