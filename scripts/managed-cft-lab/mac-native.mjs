import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readlink, realpath, rm } from 'node:fs/promises';
import { createServer as createHttp } from 'node:http';
import { createServer as createTcp } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const version = '158.0.8127.107';
assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
const browser = await realpath(process.argv[2]);
const bundle = dirname(dirname(dirname(browser)));
assert.equal(basename(browser), 'Google Chrome for Testing');
assert.equal(basename(bundle), 'Google Chrome for Testing.app');
assert.equal(execFileSync('/usr/bin/lipo', ['-archs', browser], { encoding: 'utf8' }).trim(), 'arm64');
execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'inherit', timeout: 45_000 });
const framework = join(bundle, 'Contents', 'Frameworks', 'Google Chrome for Testing Framework.framework');
assert.equal(await readlink(join(framework, 'Versions', 'Current')), version);

const nonce = randomBytes(18).toString('hex');
const fixturePath = '/fixture/' + nonce;
const reportPath = '/result/' + nonce;
const scratch = await mkdtemp(join(tmpdir(), 'managed-cft-mac-'));
const proxy = createTcp(socket => socket.destroy());
let receive;
let rejectEvidence;
const evidence = new Promise((resolve, reject) => {
  receive = resolve;
  rejectEvidence = reject;
});

const html = [
  '<!doctype html><meta charset="utf-8"><title>Managed Chrome for Testing</title>',
  '<style nonce="' + nonce + '">#result { width: 137px; }</style>',
  '<div id="result">Managed Chrome rendered this fixture</div>',
  '<script nonce="' + nonce + '">',
  '(async () => {',
  '  const hints = await navigator.userAgentData.getHighEntropyValues(["architecture", "bitness", "fullVersionList"]);',
  '  const node = document.querySelector("#result");',
  '  const body = JSON.stringify({ width: node.getBoundingClientRect().width, text: node.textContent, hints });',
  '  await fetch(' + JSON.stringify(reportPath) + ', { method: "POST", headers: { "content-type": "application/json" }, body });',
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
    }).end(html);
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
  // The browser security defaults remain enabled. The browser's proxy and DNS
  // settings restrict traffic for this loopback test; they are not a host firewall.
  child = spawn(browser, [
    '--headless=new',
    '--user-data-dir=' + join(scratch, 'profile'),
    '--disable-background-networking',
    '--disable-component-update',
    '--no-first-run',
    '--no-default-browser-check',
    '--proxy-server=http://127.0.0.1:' + proxyPort,
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    'http://127.0.0.1:' + port + fixturePath,
  ], { detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-6000); });
  const earlyExit = new Promise((_, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => reject(new Error('Chrome exited before reporting: ' + (signal ?? code))));
  });
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Chrome did not render the loopback fixture')), 45_000);
  });
  const { width, text, hints } = await Promise.race([evidence, earlyExit, timeout]);
  assert.equal(width, 137);
  assert.equal(text, 'Managed Chrome rendered this fixture');
  assert.equal(hints.architecture, 'arm');
  assert.equal(hints.bitness, '64');
  const actual = hints.fullVersionList.find(item => item.brand === 'Google Chrome' || item.brand === 'Chromium');
  assert.equal(actual?.version, version);
  console.log(JSON.stringify({ browserVersion: actual.version, architecture: 'arm64', platform: process.platform,
    signature: 'strict verification passed', frameworkLink: version, layoutWidth: width }));
} catch (error) {
  if (stderr) console.error(stderr);
  throw error;
} finally {
  clearTimeout(timer);
  try {
    if (child?.pid) {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
      if (child.exitCode === null && child.signalCode === null) {
        let termTimer;
        try {
          await Promise.race([once(child, 'exit'), new Promise(resolve => { termTimer = setTimeout(resolve, 5000); })]);
        } finally {
          clearTimeout(termTimer);
        }
      }
      if (child.exitCode === null && child.signalCode === null) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
      }
    }
  } finally {
    server.closeAllConnections();
    server.close();
    proxy.close();
    await rm(scratch, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
  }
}
