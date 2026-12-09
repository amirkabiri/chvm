import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { startHistoricalMacFixture } from '../../scripts/fixtures/historical-mac-loopback.mjs';

const observation = agent => ({ width: 120, text: 'chvm local fixture rendered', agent });
function report(url, data, headers = {}) {
  return fetch(url + '/evidence', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof data === 'string' ? data : JSON.stringify(data),
  });
}

for (const [candidate, version, product] of [
  ['arm108', '108.0.5306.0', 'Chrome'],
  ['arm92', '92.0.4506.0', 'HeadlessChrome'],
  ['intel50', '50.0.2661.0', 'Chrome'],
]) {
  test(candidate + ' serves a local fixture and accepts the exact synthetic report once', async () => {
    const fixture = await startHistoricalMacFixture(candidate);
    try {
      assert.equal(new URL(fixture.url).hostname, '127.0.0.1');
      const page = await fetch(fixture.url);
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
      const html = await page.text();
      assert.match(html, /XMLHttpRequest/);
      assert.doesNotMatch(html, /https?:\/\//);
      assert.equal((await report(fixture.url, observation(product + '/' + version), {
        'Content-Type': 'application/json;charset=UTF-8',
      })).status, 204);
      assert.deepEqual(await fixture.evidence, { candidate, width: 120, reportedVersion: version });
      assert.equal((await report(fixture.url, observation(product + '/' + version))).status, 409);
    } finally { await fixture.close(); }
  });
}

test('the M50 GUI fixture rejects headless and ambiguous observations', async () => {
  const fixture = await startHistoricalMacFixture('intel50');
  try {
    const version = '50.0.2661.0';
    const realForm = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_3) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' + version + ' Safari/537.36';
    for (const agent of [
      'HeadlessChrome/' + version,
      'Chrome/' + version + ' HeadlessChrome/' + version,
      'Chrome/' + version + ' Chrome/51.0.2704.0',
      'Non-Chrome/' + version,
    ]) {
      assert.equal((await report(fixture.url, observation(agent))).status, 422);
    }
    assert.equal((await report(fixture.url, observation(realForm))).status, 204);
    assert.deepEqual(await fixture.evidence, { candidate: 'intel50', width: 120, reportedVersion: version });
  } finally { await fixture.close(); }
});

test('unrelated paths and wrong origins, versions, or layouts cannot fulfill the fixture', async () => {
  const fixture = await startHistoricalMacFixture('arm92');
  const correct = observation('Chrome/92.0.4506.0');
  let observed = false;
  fixture.evidence.then(() => { observed = true; });
  try {
    assert.equal((await fetch(new URL('/elsewhere', fixture.url))).status, 404);
    assert.equal((await report(fixture.url, correct, { Origin: 'http://different.invalid' })).status, 400);
    assert.equal((await report(fixture.url, correct, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await report(fixture.url, '{invalid')).status, 400);
    assert.equal((await report(fixture.url, { ...correct, width: 119 })).status, 422);
    assert.equal((await report(fixture.url, observation('Chrome/92.0.4515.0'))).status, 422);
    assert.equal((await report(fixture.url, 'x'.repeat(4097))).status, 413);
    assert.equal(observed, false);
    assert.equal((await report(fixture.url, correct)).status, 204);
    assert.deepEqual(await fixture.evidence, { candidate: 'arm92', width: 120, reportedVersion: '92.0.4506.0' });
  } finally { await fixture.close(); }
});

test('only the M108 control accepts a reduced UA and does not label it as an exact version', async () => {
  const fixture = await startHistoricalMacFixture('arm108');
  try {
    for (const version of ['108.0.5307.0', '109.0.0.0']) {
      assert.equal((await report(fixture.url, observation('Chrome/' + version))).status, 422);
    }
    assert.equal((await report(fixture.url, observation('Chrome/108.0.0.0'))).status, 204);
    assert.deepEqual(await fixture.evidence, { candidate: 'arm108', width: 120, reportedVersion: '108.0.0.0' });
  } finally { await fixture.close(); }

  for (const [candidate, version] of [['arm92', '92.0.0.0'], ['intel50', '50.0.0.0']]) {
    const legacy = await startHistoricalMacFixture(candidate);
    try {
      assert.equal((await report(legacy.url, observation('Chrome/' + version))).status, 422);
    } finally { await legacy.close(); }
  }
});

test('rejects a build outside the explicit candidates', async () => {
  await assert.rejects(startHistoricalMacFixture('latest'), /Choose arm108\|arm92\|intel50/);
});


test('the command-line entry point prints a local URL and exits after a matching synthetic report', async () => {
  const script = fileURLToPath(new URL('../../scripts/fixtures/historical-mac-loopback.mjs', import.meta.url));
  const child = spawn(process.execPath, [script, 'arm92'], {
    stdio: ['ignore', 'pipe', 'pipe'], timeout: 5_000,
  });
  const closed = once(child, 'close');
  const lines = createInterface({ input: child.stdout });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  try {
    let sent = false;
    let result;
    for await (const line of lines) {
      if (line.startsWith('http://127.0.0.1:')) {
        assert.equal((await report(line, observation('Chrome/92.0.4506.0'))).status, 204);
        sent = true;
      } else if (line.startsWith('{')) {
        result = JSON.parse(line);
      }
    }
    assert.equal(sent, true);
    assert.deepEqual(result, { candidate: 'arm92', width: 120, reportedVersion: '92.0.4506.0' });
    assert.deepEqual(await closed, [0, null], stderr);
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
});
