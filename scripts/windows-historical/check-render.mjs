// Windows-only compatibility fixture. No browser settings or system policy are changed.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { mkdtemp, realpath } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
assert.equal(process.env.RUNNER_OS, 'Windows');
assert.equal(process.env.RUNNER_ARCH, 'X64');
assert.equal(process.env.SystemRoot?.toLowerCase(), 'c:\\windows');
const scratch = await realpath(process.env.RUNNER_TEMP);
const root = await realpath(process.env.CHVM_WINDOWS_HISTORICAL_ROOT);
assert.equal(dirname(root).toLowerCase(), scratch.toLowerCase());
assert.match(basename(root), /^chvm-win-legacy-[a-f0-9]{32}$/);
const browserPath = join(root, 'browser', 'chrome-win32', 'chrome.exe');
assert.equal((await realpath(browserPath)).toLowerCase(), browserPath.toLowerCase());
const hash = createHash('sha256');
for await (const data of createReadStream(browserPath)) hash.update(data);
assert.equal(hash.digest('hex'), '1417e4856342a6a2510a3a00a19758499a5416a20d23d2205fbc0d4b4f2a8674');
const profile = await mkdtemp(join(root, 'profile-'));

const nonce = randomBytes(24).toString('hex');
const visibleUri = '/fixture/' + nonce;
const proofUri = '/proof/' + nonce;
const targetUA = /(?:HeadlessChrome|Chrome)\/70\.0\.3538\.0(?:\s|$)/;
const html = '<!doctype html><meta charset="utf-8"><title>Chromium compatibility</title>' +
  '<style nonce="' + nonce + '">#proof { display:block; width:97px }</style>' +
  '<div id="proof">Chromium compatibility</div><script nonce="' + nonce + '">' +
  'var request = new XMLHttpRequest();' +
  'request.open("POST",' + JSON.stringify(proofUri) + ');' +
  'request.send(JSON.stringify({width:document.getElementById("proof").getBoundingClientRect().width}));' +
  '</script>';

let browser;
let closed;
let timer;
let observer;
let getCount = 0;
let postCount = 0;
const proxy = net.createServer(socket => socket.destroy());
const listen = async server => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
};
let resolveProof, rejectProof;
const proof = new Promise((resolve, reject) => { resolveProof = resolve; rejectProof = reject; });
const fixture = http.createServer((req, res) => {
  if (!targetUA.test(req.headers['user-agent'] ?? '')) { res.writeHead(404).end(); return; }
  if (req.method === 'GET' && req.url === visibleUri && !getCount++) {
    res.writeHead(200,{
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'nonce-" + nonce +
        "'; script-src 'nonce-" + nonce + "'; connect-src 'self'",
    });
    // Keep the private response open while the read-only token observer samples the renderer.
    res.write(html);
    observer = exec(join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
      '-NoProfile', '-NonInteractive', '-File', fileURLToPath(new URL('./check-renderer-token.ps1', import.meta.url)),
      '-BrowserPid', String(browser.pid), '-BrowserPath', browserPath, '-ProfilePath', profile,
    ], { timeout: 30_000, windowsHide: true }).then(({stdout}) => {
      const token = JSON.parse(stdout);
      assert.equal(token.status, 'observed-restricted-renderer');
      assert.equal(token.browserPid, browser.pid);
      assert.ok(token.rendererIntegrityRid < token.browserIntegrityRid);
      assert.ok(token.rendererRestrictedSidCount > token.browserRestrictedSidCount);
    });
    observer.then(() => res.end(), () => { res.end(); rejectProof(new Error('No attributed restricted renderer was observed.')); });
    return;
  }
  if (req.method === 'POST' && req.url === proofUri && !postCount++) {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 256) req.destroy();
    });
    req.on('end', () => {
      res.writeHead(204).end();
      try {
        assert.deepEqual(JSON.parse(body), { width: 97 });
        resolveProof();
      } catch { rejectProof(new Error('The local layout fixture did not report the required result.')); }
    });
    return;
  }
  res.writeHead(404).end();
});

try {
  const proxyPort = await listen(proxy);
  const fixturePort = await listen(fixture);
  // Only the generated loopback URL is given to the browser. A loopback reject proxy,
  // disabled background requests and failed DNS are browser-level controls, not a host firewall.
  // Google's legacy headless documentation recommends software rendering on Windows.
  browser = spawn(browserPath, [
    '--headless', '--disable-gpu', '--enable-logging=stderr', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-quic',
    '--proxy-server=http://127.0.0.1:' + proxyPort,
    // Chromium before M72 did not implicitly exempt loopback from manual proxies.
    '--proxy-bypass-list=127.0.0.1',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    'http://127.0.0.1:' + fixturePort + visibleUri,
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let diagnostic = '';
  browser.stderr.setEncoding('utf8');
  browser.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-4_096); });
  closed = new Promise(resolve => browser.once('close', resolve));
  const exit = new Promise((_, reject) => {
    browser.once('error', () => reject(new Error('The stock runner could not start the verified executable.')));
    browser.once('close', code => {
      const knownCategories = ['sandbox', 'gpu', 'headless', 'network'].filter(name =>
        diagnostic.toLowerCase().includes(name));
      reject(new Error('Browser closed before verified rendering: exit ' + code +
        '; local GETs ' + getCount + '; local POSTs ' + postCount +
        '; diagnostic categories ' + knownCategories.join(',')));
    });
  });
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out awaiting local layout and renderer evidence; local GETs ' + getCount + '; local POSTs ' + postCount)), 60_000);
  });
  await Promise.race([proof, timeout, exit]);
  assert.ok(observer, 'Missing attributed renderer observation');
  await Promise.race([observer, timeout, exit]);
  assert.equal(getCount, 1);
  assert.equal(postCount, 1);
  console.log('Stock Windows x64 Chromium 70.0.3538.0 rendered a local 97-pixel layout; a same-image restricted renderer was observed.');
} finally {
  clearTimeout(timer);
  try {
    if (browser?.pid && browser.exitCode === null && browser.signalCode === null) {
      await exec(join(process.env.SystemRoot, 'System32', 'taskkill.exe'),
        ['/PID', String(browser.pid), '/T', '/F'], { timeout: 10_000, windowsHide: true }).catch(error => {
          if (browser.exitCode === null && browser.signalCode === null) throw error;
        });
    }
  } finally {
    fixture.closeAllConnections();
    fixture.close();
    proxy.close();
  }
  if (closed) await closed;
}
