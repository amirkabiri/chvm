import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const source = process.env.CHVM_EXAMPLE_UNDER_TEST ?? dirname(fileURLToPath(import.meta.url));
const loopback = '127.0.0.1,localhost';

test('Cypress install inherits proxy bypasses, but test runs use the loopback-only list', () => {
  const work = mkdtempSync(join(tmpdir(), 'chvm proxy example test '));
  try {
    const bin = join(work, 'node_modules', '.bin');
    const log = join(work, 'children.jsonl');
    mkdirSync(bin, { recursive: true });
    for (const file of ['run.mjs', 'package.json', 'fixture.html']) {
      copyFileSync(join(source, file), join(work, file));
    }
    // A child shim records only the synthetic inputs and POSTs to the real
    // launcher fixture. It does not install or run any browser.
    const shim = '#!' + process.execPath + '\n' + `
const { appendFileSync, mkdirSync, readFileSync } = require('node:fs');
const { basename, join } = require('node:path');
const { request } = require('node:http');
const assert = require('node:assert/strict');
const binary = basename(process.argv[1]);
const action = process.argv[2];
const e = process.env;
appendFileSync(e.RECORD_CHILDREN, JSON.stringify({
  binary, action, lower: e.no_proxy, upper: e.NO_PROXY, https: e.HTTPS_PROXY,
  http: e.HTTP_PROXY, all: e.ALL_PROXY, mirror: e.CYPRESS_DOWNLOAD_MIRROR,
  cache: e.CYPRESS_CACHE_FOLDER, origin: e.LAB_ORIGIN, deny: e.LAB_DENY_PROXY,
}) + '\\n');
if (binary === 'chvm') {
  if (action === '--version') console.log(JSON.parse(readFileSync('package.json')).dependencies.chvm);
  if (action === 'install') mkdirSync(e.CHVM_HOME, { recursive: true });
  if (action === 'which') console.log(join(e.CHVM_HOME, 'providers/chrome-for-testing/linux64',
    process.argv[3], 'chrome-linux64/chrome'));
} else if (binary === 'cypress' && action === 'install') {
  // Only record what a real installer would have inherited.
} else {
  assert.ok((binary === 'cypress' && action === 'run') || (binary === 'playwright' && action === 'test'));
  const url = new URL('/result', e.LAB_ORIGIN);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.protocol, 'http:');
  const post = request(url, { method: 'POST' }, response => {
    assert.equal(response.statusCode, 200);
    response.resume();
  });
  post.setTimeout(3000, () => post.destroy(new Error('Fixture timed out')));
  post.end();
}
`;
    for (const name of ['chvm', 'playwright', 'cypress']) {
      writeFileSync(join(bin, name), shim, { mode: 0o755 });
    }
    const env = {
      RECORD_CHILDREN: log,
      HTTPS_PROXY: 'https://proxy.example.test:4443',
      HTTP_PROXY: 'http://proxy.example.test:4080',
      ALL_PROXY: 'http://fallback.example.test:4080',
      NO_PROXY: 'mirror.example.test',
      no_proxy: 'lower.example.test',
      CYPRESS_DOWNLOAD_MIRROR: 'https://mirror.example.test',
      CYPRESS_CACHE_FOLDER: join(work, 'caller override'),
    };
    execFileSync(process.execPath, ['run.mjs'], { cwd: work, env, timeout: 20_000 });
    const rows = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const installs = rows.filter(row => row.binary === 'cypress' && row.action === 'install');
    assert.equal(installs.length, 1);
    const [install] = installs;
    for (const row of rows.filter(row => row.binary === 'chvm').concat(install)) {
      assert.equal(row.upper, env.NO_PROXY);
      assert.equal(row.lower, env.no_proxy);
      assert.equal(row.https, env.HTTPS_PROXY);
      assert.equal(row.http, env.HTTP_PROXY);
      assert.equal(row.all, env.ALL_PROXY);
      assert.equal(row.mirror, env.CYPRESS_DOWNLOAD_MIRROR);
      assert.equal(row.origin, undefined);
      assert.equal(row.deny, undefined);
    }
    assert.ok(install.cache.endsWith('/Cypress executable cache'));
    assert.notEqual(install.cache, env.CYPRESS_CACHE_FOLDER);
    for (const binary of ['cypress', 'playwright']) {
      const runs = rows.filter(row => row.binary === binary && row.action !== 'install');
      assert.equal(runs.length, 4);
      for (const row of runs) {
        assert.equal(row.upper, loopback);
        assert.equal(row.lower, loopback);
        assert.equal(row.cache, install.cache);
        assert.equal(new URL(row.origin).hostname, '127.0.0.1');
        assert.equal(new URL(row.deny).hostname, '127.0.0.1');
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
