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
const milestone = process.argv[2];
assert.ok(milestone === '50' || milestone === '70', 'Expected one qualified research pin.');
const graphical = milestone === '50';
const version = graphical ? '50.0.2661.0' : '70.0.3538.0';
const expectedHash = graphical
  ? 'c816e54018e4632fe4a7a1b350b6b77f04453cb234315da03fe2ba93879d577c'
  : '1417e4856342a6a2510a3a00a19758499a5416a20d23d2205fbc0d4b4f2a8674';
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
assert.equal(hash.digest('hex'), expectedHash);
const inertControl = join(root, 'network-control.exe');
assert.equal((await realpath(process.env.CHVM_WINDOWS_HISTORICAL_CONTROL)).toLowerCase(), inertControl.toLowerCase());
const profile = await mkdtemp(join(root, 'profile-'));

const nonce = randomBytes(24).toString('hex');
const visibleUri = '/fixture/' + nonce;
const proofUri = '/proof/' + nonce;
const targetUA = new RegExp('(?:HeadlessChrome|Chrome)/' + version.replaceAll('.', '\\.') + '(?:\\s|$)');
const windowTitle = 'Chromium compatibility ' + nonce;
const html = '<!doctype html><meta charset="utf-8"><title>' + windowTitle + '</title>' +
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
  if (req.method === 'GET' && req.url === '/containment-control/' + nonce) {
    res.writeHead(204).end();
    return;
  }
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
      '-Mode', graphical ? 'graphical' : 'headless',
    ], { timeout: 30_000, windowsHide: true }).then(({stdout}) => {
      const token = JSON.parse(stdout);
      assert.equal(token.status, 'observed-restricted-renderer');
      assert.equal(token.browserPid, browser.pid);
      assert.ok(token.rendererIntegrityRid < token.browserIntegrityRid);
      assert.ok(token.rendererRestrictedSidCount > token.browserRestrictedSidCount);
    }).catch(() => { throw new Error('Could not verify the private browser renderer token.'); });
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
  await exec(inertControl, [
    '--silent', '--output', 'NUL', '--fail', '--max-time', '6', '--noproxy', '*',
    'http://127.0.0.1:' + fixturePort + '/containment-control/' + nonce,
  ], { timeout: 8_000, windowsHide: true });
  console.log('Inert loopback control: reachable during fixture containment.');
  // Only the generated loopback URL is given to the browser. A loopback reject proxy,
  // disabled background requests and failed DNS are browser-level controls, not a host firewall.
  // Google's legacy headless documentation recommends software rendering on Windows.
  browser = spawn(browserPath, [
      ...(graphical ? [] : ['--headless', '--disable-gpu']), '--enable-logging=stderr', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-quic',
    '--proxy-server=http://127.0.0.1:' + proxyPort,
    // Chromium before M72 did not implicitly exempt loopback from manual proxies.
    '--proxy-bypass-list=127.0.0.1',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    'http://127.0.0.1:' + fixturePort + visibleUri,
  ], { windowsHide: !graphical, stdio: ['ignore', 'ignore', 'pipe'] });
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
  if (graphical) {
    const verifyWindow = [
      "$ErrorActionPreference = 'Stop'",
      'for ($i = 0; $i -lt 30; $i++) {',
      '  $p = Get-Process -Id ([int]$env:CHVM_WINDOW_PID) -ErrorAction Stop',
      '  if ($p.Path -ine $env:CHVM_WINDOW_EXE) { throw "Owned GUI image changed." }',
      '  if ($p.MainWindowHandle -ne 0 -and $p.MainWindowTitle.StartsWith($env:CHVM_WINDOW_TITLE, [StringComparison]::Ordinal)) { exit 0 }',
      '  Start-Sleep -Milliseconds 200',
      '}',
      'throw "No owned, fixture-titled visible window was observed."',
    ].join('\n');
    await exec(join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
      '-NoProfile', '-NonInteractive', '-Command', verifyWindow,
    ], { timeout: 10_000, windowsHide: true, env: {
      ...process.env, CHVM_WINDOW_PID: String(browser.pid), CHVM_WINDOW_EXE: browserPath, CHVM_WINDOW_TITLE: windowTitle,
    } });
  }
  console.log('Stock Windows x64 Chromium ' + version + ' (' + (graphical ? 'x86 graphical' : 'x64 headless') +
    ') rendered a local 97-pixel layout with a same-image restricted renderer.');
  if (graphical) console.log('Observed a visible fixture-titled window belonging to the same browser PID.');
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
