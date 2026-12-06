import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const registry = 'https://registry.npmjs.org/';
const visibilityBudgetMs = 12 * 60_000;
const requestCapMs = 5000;
const rapidPollMs = 5000;
const rapidWindowMs = 60_000;
const laterPollMs = 15_000;

const isRetryable = status => status === 404 || status === 429 || (status >= 500 && status <= 599);

// Read-only verification. An npm acknowledgment, missing metadata, or public
// metadata for another version is never evidence that this exact artifact is visible.
export async function verifyRegistryVisibility({
  version, integrity, verificationPrefix = 'release',
  fetchImpl = fetch, now = performance.now.bind(performance), sleep = delay,
}) {
  assert.ok(typeof version === 'string' && /^[0-9]+\.[0-9]+\.[0-9]+$/.test(version),
    'Expected an exact stable npm version');
  assert.ok(typeof integrity === 'string' && /^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity),
    'Expected a sealed npm SHA-512 digest');
  assert.ok(typeof verificationPrefix === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(verificationPrefix),
    'Invalid registry verification prefix');

  const start = now();
  const deadline = start + visibilityBudgetMs;
  let attempts = 0;
  let status = 'no request completed';
  while (true) {
    const remaining = Math.floor(deadline - now());
    if (remaining < 1) break;
    attempts++;
    const url = new URL('chvm/' + version, registry);
    url.searchParams.set('verification', verificationPrefix + '-' + attempts);
    const signal = AbortSignal.timeout(Math.min(requestCapMs, remaining));

    let response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: { 'Cache-Control': 'no-cache' },
        redirect: 'error',
        signal,
      });
      status = 'HTTP ' + response.status;
    } catch {
      status = 'request failed';
    }
    if (response?.status === 200) {
      let info;
      try {
        info = await response.json();
      } catch (error) {
        if (error instanceof SyntaxError) throw new Error('Registry verification returned invalid JSON');
        if (signal.aborted && error instanceof DOMException &&
            (error.name === 'AbortError' || error.name === 'TimeoutError')) {
          status = 'request timed out reading metadata';
        } else if (error instanceof TypeError) {
          status = 'request failed reading metadata';
        } else {
          throw new Error('Registry verification could not read metadata');
        }
      }
      if (status === 'HTTP 200') {
        assert.ok(info?.name === 'chvm' && info.version === version,
          'Registry verification returned a different package or version');
        assert.ok(info.dist?.integrity === integrity, 'Registry verification integrity mismatch');
        const elapsedMs = now() - start;
        if (elapsedMs >= visibilityBudgetMs) break;
        return { elapsedMs, attempts };
      }
    } else if (response) {
      void response.body?.cancel().catch(() => {});
      if (!isRetryable(response.status)) {
        throw new Error('Registry verification stopped at non-retryable ' + status);
      }
    }
    const current = now();
    if (current >= deadline) break;
    const interval = current - start < rapidWindowMs ? rapidPollMs : laterPollMs;
    await sleep(Math.min(interval, deadline - current));
  }
  throw new Error(`Registry integrity unverified after ${attempts} verification attempt(s) (${status}); inspect exact npm version and Git tags before any retry`);
}
