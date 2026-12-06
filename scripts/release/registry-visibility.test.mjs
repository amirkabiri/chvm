import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyRegistryVisibility } from './registry-visibility.mjs';

const version = '1.9.1';
const integrity = 'sha512-' + Buffer.alloc(64, 1).toString('base64');
const otherIntegrity = 'sha512-' + Buffer.alloc(64, 2).toString('base64');
const expected = { name: 'chvm', version, dist: { integrity } };
const ok = (body = expected) => Response.json(body);
const http = status => new Response(null, { status });

function fixture(handle) {
  let time = 0;
  const calls = [];
  const waits = [];
  return {
    calls,
    waits,
    get time() { return time; },
    run: (overrides = {}) => verifyRegistryVisibility({
      version, integrity, verificationPrefix: 'run_123-2',
      now: () => time,
      sleep: ms => { waits.push(ms); time += ms; },
      fetchImpl: async (url, options) => {
        calls.push({ url, options });
        return handle({ attempt: calls.length, time, advance: ms => { time += ms; } });
      },
      ...overrides,
    }),
  };
}

test('allows exact visibility after six minutes without falling back from the fixed read-only route', async () => {
  const f = fixture(({ time }) => time >= 360_000 ? ok() : http(404));
  const result = await f.run();
  assert.equal(result.elapsedMs, 360_000);
  assert.equal(result.attempts, f.calls.length);
  assert.deepEqual(f.waits.slice(0, 12), Array(12).fill(5000));
  assert.deepEqual(f.waits.slice(12), Array(f.waits.length - 12).fill(15_000));
  for (const [index, { url, options }] of f.calls.entries()) {
    assert.equal(url.href, `https://registry.npmjs.org/chvm/${version}?verification=run_123-2-${index + 1}`);
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers['Cache-Control'], 'no-cache');
    assert.ok(options.signal instanceof AbortSignal);
  }
});

test('does not wait on or accept a registry record with the wrong package, version, or digest', async () => {
  for (const body of [
    { ...expected, name: 'not-chvm' },
    { ...expected, version: '1.9.0' },
    null,
    { ...expected, dist: { integrity: otherIntegrity } },
    { ...expected, dist: {} },
  ]) {
    const f = fixture(() => ok(body));
    await assert.rejects(f.run(), /different package or version|integrity mismatch/);
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.waits, []);
  }
});

test('malformed JSON and non-retryable HTTP status fail on the first request', async () => {
  for (const [response, diagnostic] of [
    [() => new Response('{'), /invalid JSON/],
    [() => http(403), /non-retryable HTTP 403/],
    [() => http(302), /non-retryable HTTP 302/],
    [() => http(204), /non-retryable HTTP 204/],
  ]) {
    const f = fixture(response);
    await assert.rejects(f.run(), diagnostic);
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.waits, []);
  }
});

test('deadline accounts for network time, HTTP time, and a shortened final wait', async () => {
  const f = fixture(({ attempt, advance }) => {
    advance(3000);
    if (attempt % 3 === 1) throw new TypeError('fixture request exception');
    return http(attempt % 3 === 2 ? 429 : 503);
  });
  await assert.rejects(f.run(), /Registry integrity unverified .* inspect exact npm version and Git tags/);
  assert.equal(f.time, 720_000);
  assert.equal(f.waits.at(-1), 5000);
  assert.ok(f.calls.length > 2);
});

test('permanent lack of visibility stops after twelve minutes', async () => {
  const f = fixture(() => http(404));
  await assert.rejects(f.run(), /Registry integrity unverified .*HTTP 404/);
  assert.equal(f.time, 720_000);
  assert.equal(f.calls.length, 56);
});

test('transient network, rate-limit, and server failures can recover without an alternate route', async () => {
  const f = fixture(({ attempt }) => {
    if (attempt === 1) throw new TypeError('fixture request exception');
    if (attempt === 2) return http(429);
    if (attempt === 3) return http(503);
    return ok();
  });
  assert.deepEqual(await f.run(), { elapsedMs: 15_000, attempts: 4 });
  assert.ok(f.calls.every(({ url }) => url.hostname === 'registry.npmjs.org' && url.pathname === '/chvm/1.9.1'));
});

test('an interrupted HTTP 200 body can retry the same exact endpoint', async () => {
  const f = fixture(({ attempt }) => attempt === 1
    ? Object.assign(ok(), {
      async json() { throw new TypeError('fixture body transport error'); },
    })
    : ok());
  assert.deepEqual(await f.run(), { elapsedMs: 5000, attempts: 2 });
  assert.ok(f.calls.every(({ url }) => url.hostname === 'registry.npmjs.org' && url.pathname === '/chvm/1.9.1'));
});

test('an unexpected body-reader failure is terminal and sanitized', async () => {
  const f = fixture(() => Object.assign(ok(), {
    async json() { throw new Error('fixture body reader details'); },
  }));
  await assert.rejects(f.run(), error => {
    assert.match(String(error), /Registry verification could not read metadata/);
    assert.doesNotMatch(String(error), /fixture body reader details/);
    return true;
  });
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.waits, []);
});

test('does not accept an otherwise matching body completed at the deadline', async () => {
  const f = fixture(({ time, advance }) => {
    if (time !== 705_000) return http(404);
    return Object.assign(ok(), {
      async json() {
        advance(15_000);
        return expected;
      },
    });
  });
  await assert.rejects(f.run(), /Registry integrity unverified .*HTTP 200/);
  assert.equal(f.time, 720_000);
});

test('does not disclose an unexpected registry digest or the verification URL', async () => {
  const f = fixture(() => ok({ ...expected, dist: { integrity: 'registry controlled content' } }));
  await assert.rejects(f.run(), error => {
    assert.match(String(error), /Registry verification integrity mismatch/);
    assert.doesNotMatch(String(error), /registry controlled content|run_123|https:\/\//);
    return true;
  });
});

test('invalid version, digest, or diagnostic prefix cannot issue any requests', async () => {
  const f = fixture(() => ok());
  await assert.rejects(f.run({ version: '../../something' }), /exact stable npm version/);
  await assert.rejects(f.run({ integrity: 'sha512-invalid' }), /sealed npm SHA-512 digest/);
  await assert.rejects(f.run({ verificationPrefix: '&something' }), /Invalid registry verification prefix/);
  assert.equal(f.calls.length, 0);
});
