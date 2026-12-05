import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { createServer as createHttp } from 'node:http';
import { createServer as createTcp } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

assert.equal(process.platform, 'linux');
assert.equal(process.arch, 'arm64');
assert.notEqual(process.getuid(), 0);
const executable = process.argv[2];
const version = '158.0.8127.107';
const elf = await open(executable, 'r');
try {
  const header = Buffer.alloc(20);
  assert.equal((await elf.read(header, 0, header.length, 0)).bytesRead, header.length);
  assert.equal(header.subarray(0, 6).toString('hex'), '7f454c460201', 'Expected 64-bit little-endian ELF');
  assert.equal(header.readUInt16LE(18), 0x00b7, 'Expected native AArch64 executable');
} finally {
  await elf.close();
}

function connectCdp(child) {
  const input = child.stdio[3];
  const output = child.stdio[4];
  let data = '';
  let nextId = 0;
  let failure;
  const pending = new Map();

  function stop(error) {
    failure ??= error;
    for (const { timer, reject } of pending.values()) {
      clearTimeout(timer);
      reject(failure);
    }
    pending.clear();
  }

  input.on('error', stop);
  output.on('error', stop);
  output.on('end', () => stop(new Error('Chromium closed the DevTools pipe.')));
  output.setEncoding('utf8');
  output.on('data', chunk => {
    data += chunk;
    if (data.length > 1024 * 1024) {
      stop(new Error('Unexpectedly large DevTools message.'));
      return;
    }
    let end;
    while ((end = data.indexOf('\0')) !== -1) {
      const raw = data.slice(0, end);
      data = data.slice(end + 1);
      let reply;
      try {
        reply = JSON.parse(raw);
      } catch (error) {
        stop(error);
        return;
      }
      const request = pending.get(reply.id);
      if (!request) continue;
      pending.delete(reply.id);
      clearTimeout(request.timer);
      if (reply.error) request.reject(new Error(request.name + ': ' + reply.error.message));
      else request.resolve(reply.result);
    }
  });

  function send(method, params, sessionId) {
    if (failure) return Promise.reject(failure);
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Timed out waiting for Chromium DevTools: ' + method));
      }, 12_000);
      pending.set(id, { name: method, resolve, reject, timer });
      input.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  }

  return { send, stop };
}

const profile = await mkdtemp(join(tmpdir(), 'chrome-arm64-native-'));
const nonce = randomBytes(18).toString('hex');
const path = '/fixture/' + nonce;
const reportPath = '/result/' + nonce;
let report;
let rejectReport;
const evidence = new Promise((resolve, reject) => {
  report = resolve;
  rejectReport = reject;
});
const fixture = [
  '<!doctype html><meta charset="utf-8"><title>Native ARM64 Chrome smoke</title>',
  '<style nonce="' + nonce + '">#result { width: 137px; }</style>',
  '<div id="result">Native ARM64 layout verified</div>',
  '<script nonce="' + nonce + '">',
  '(async () => {',
  '  const hints = await navigator.userAgentData.getHighEntropyValues(["architecture", "bitness", "fullVersionList"]);',
  '  const node = document.getElementById("result");',
  '  await fetch(' + JSON.stringify(reportPath) + ', { method: "POST",',
  '    headers: { "Content-Type": "application/json" },',
  '    body: JSON.stringify({ width: node.getBoundingClientRect().width, text: node.textContent, hints }) });',
  '})().catch(console.error);',
  '</script>',
].join('\n');
const denialProxy = createTcp(socket => socket.destroy());
const host = createHttp((req, res) => {
  if (req.method === 'GET' && req.url === path) {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'nonce-" + nonce +
        "'; style-src 'nonce-" + nonce + "'; connect-src 'self'",
    }).end(fixture);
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
      report(JSON.parse(body));
      res.writeHead(204).end();
    } catch (error) {
      rejectReport(error);
      res.writeHead(400).end();
    }
  });
});

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

let browser;
let cdp;
let stderr = '';
let timeout;
try {
  const proxyPort = await listen(denialProxy);
  const fixturePort = await listen(host);
  browser = spawn(executable, [
    '--headless=new',
    '--user-data-dir=' + profile,
    '--remote-debugging-pipe',
    '--no-first-run',
    '--proxy-server=http://127.0.0.1:' + proxyPort,
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    'http://127.0.0.1:' + fixturePort + path,
  ], { detached: true, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  browser.stderr.setEncoding('utf8');
  browser.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-10_000); });
  cdp = connectCdp(browser);
  const exited = new Promise((_, reject) => {
    browser.once('error', reject);
    browser.once('exit', (code, signal) => reject(new Error('Stock Chrome exited: ' + (signal ?? code))));
  });
  const deadline = new Promise((_, reject) => {
    timeout = setTimeout(() => reject(new Error('Stock Chrome did not produce native proof in 45 seconds.')), 45_000);
  });
  const verify = async () => {
    const [build, rendered] = await Promise.all([cdp.send('Browser.getVersion'), evidence]);
    assert.equal(build.product.split('/').at(-1), version);
    assert.equal(rendered.width, 137);
    assert.equal(rendered.text, 'Native ARM64 layout verified');
    assert.equal(rendered.hints.architecture, 'arm');
    assert.equal(rendered.hints.bitness, '64');
    assert.ok(rendered.hints.fullVersionList.some(row =>
      ['Chromium', 'Google Chrome'].includes(row.brand) && row.version === version
    ), 'Fixture browser did not report the full pinned version');

    const { targetId } = await cdp.send('Target.createTarget', { url: 'chrome://sandbox/' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    let status = '';
    for (let i = 0; i < 20; i++) {
      const { result } = await cdp.send('Runtime.evaluate', {
        expression: "document.body?.innerText ?? ''", returnByValue: true,
      }, sessionId);
      status = result.value ?? '';
      if (/You are adequately sandboxed/i.test(status)) break;
      await sleep(100);
    }
    assert.match(status, /You are adequately sandboxed/i, 'Chromium did not report an active sandbox');

    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
    let attestedRenderer;
    for (const { id, type } of processInfo) {
      if (type !== 'renderer' || !Number.isSafeInteger(id) || id <= 0) continue;
      const procStatus = await readFile('/proc/' + id + '/status', 'utf8').catch(error => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      if (/^Seccomp:\s*2\s*$/m.test(procStatus) && /^NoNewPrivs:\s*1\s*$/m.test(procStatus)) {
        attestedRenderer = { pid: id, seccomp: 2, noNewPrivs: 1 };
        break;
      }
    }
    assert.ok(attestedRenderer, 'No running renderer reported both seccomp filtering and NoNewPrivs');
    console.log(JSON.stringify({
      version, architecture: process.arch, layoutWidth: rendered.width,
      browserSandbox: 'adequate', renderer: attestedRenderer,
    }));
  };
  await Promise.race([verify(), exited, deadline]);
} catch (error) {
  if (stderr) console.error(stderr);
  throw error;
} finally {
  clearTimeout(timeout);
  cdp?.stop(new Error('Smoke ended.'));
  try {
    if (browser?.pid) {
      try {
        process.kill(-browser.pid, 'SIGKILL');
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
  } finally {
    host.closeAllConnections();
    host.close();
    denialProxy.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
}
