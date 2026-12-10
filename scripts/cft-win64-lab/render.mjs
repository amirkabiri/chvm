import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer as createHttp } from 'node:http';
import { createServer as createTcp } from 'node:net';
import { basename, join } from 'node:path';

assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
const browser = process.env.WIN_CFT_EXE;
const lab = process.env.WIN_CFT_LAB;
assert.equal(basename(browser), 'chrome.exe');
const nonce = randomBytes(18).toString('hex');
const fixturePath = '/fixture/' + nonce;
const reportPath = '/result/' + nonce;
const proxy = createTcp(socket => socket.destroy());
let receive;
let rejectEvidence;
const evidence = new Promise((resolve, reject) => {
  receive = resolve;
  rejectEvidence = reject;
});
const page = [
  '<!doctype html><meta charset="utf-8"><title>Stock Windows CfT check</title>',
  '<style nonce="' + nonce + '">#proof { width:137px }</style>',
  '<div id="proof">Rendered by stock Windows Chrome for Testing</div>',
  '<script nonce="' + nonce + '">',
  '(async () => {',
  '  const hints = await navigator.userAgentData.getHighEntropyValues(["architecture","bitness","fullVersionList","wow64"]);',
  '  const box = document.querySelector("#proof");',
  '  await fetch(' + JSON.stringify(reportPath) + ', { method:"POST",',
  '    headers:{"Content-Type":"application/json"},',
  '    body:JSON.stringify({ width:box.getBoundingClientRect().width, text:box.textContent, hints }) });',
  '})().catch(console.error);',
  '</script>',
].join('\n');
const server = createHttp((req, res) => {
  if (req.method === 'GET' && req.url === fixturePath) {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'nonce-" + nonce +
        "'; style-src 'nonce-" + nonce + "'; connect-src 'self'",
    }).end(page);
    return;
  }
  if (req.method !== 'POST' || req.url !== reportPath) {
    res.writeHead(404).end();
    return;
  }
  let body = '';
  req.setEncoding('utf8');
  req.on('data', chunk => {
    body += chunk;
    if (body.length > 16_384) req.destroy();
  });
  req.on('end', () => {
    try {
      receive(JSON.parse(body));
      res.writeHead(204).end();
    } catch (error) {
      rejectEvidence(error);
      res.writeHead(400).end();
    }
  });
});
async function start(listener) {
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  return listener.address().port;
}

let child;
let timer;
let stderr = '';
try {
  const proxyPort = await start(proxy);
  const port = await start(server);
  // Tests only the stock process launch; it never handles, dismisses, or
  // overrides a Windows warning, policy failure, or browser sandbox failure.
  child = spawn(browser, [
    '--headless=new',
    '--user-data-dir=' + join(lab, 'disposable profile'),
    '--disable-background-networking',
    '--disable-component-update',
    '--no-first-run',
    '--no-default-browser-check',
    '--proxy-server=http://127.0.0.1:' + proxyPort,
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    'http://127.0.0.1:' + port + fixturePath,
  ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-6000); });
  const exited = new Promise((_, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => reject(new Error('Stock Chrome did not stay running: ' + (signal ?? code))));
  });
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Stopped: stock Chrome did not report without intervention.')), 35_000);
  });
  const { width, text, hints } = await Promise.race([evidence, exited, timeout]);
  assert.equal(width, 137);
  assert.equal(text, 'Rendered by stock Windows Chrome for Testing');
  assert.equal(hints.architecture, 'x86');
  assert.equal(hints.bitness, '64');
  assert.notEqual(hints.wow64, true);
  const actual = hints.fullVersionList.find(item => item.brand === 'Google Chrome' || item.brand === 'Chromium');
  assert.equal(actual?.version, '158.0.8127.107');
  console.log(JSON.stringify({ browserVersion: actual.version, platform: 'Windows', architecture: 'x64',
    layoutWidth: width, isolation: 'loopback and disposable profile', securityOverrides: false }));
} catch (error) {
  if (stderr) console.error(stderr);
  throw error;
} finally {
  clearTimeout(timer);
  try {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      try {
        execFileSync(join(process.env.SystemRoot, 'System32', 'taskkill.exe'),
          ['/PID', String(child.pid), '/T', '/F'], { timeout: 5000, stdio: 'ignore', windowsHide: true });
      } catch (error) {
        if (child.exitCode === null && child.signalCode === null) throw error;
      }
    }
  } finally {
    server.closeAllConnections();
    server.close();
    proxy.close();
  }
}
