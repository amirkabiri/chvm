import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const fixture = '<!doctype html><meta charset=utf-8><title>HTML-in-Canvas compatibility</title>' +
  '<canvas id=c content=drawable width=64 height=64><div id=tile drawable style="width:24px;height:24px;background:rgb(32,160,96)"></div></canvas>' +
  '<script>(()=>{const c=document.querySelector("#c"),ctx=c.getContext("2d"),tile=document.querySelector("#tile");' +
  'const supported=c.content==="drawable" && typeof ctx.drawElementImage==="function";let attempts=0;' +
  'function draw(){try{if(supported)ctx.drawElementImage(tile,0,0);else{ctx.fillStyle="rgb(32,160,96)";ctx.fillRect(0,0,24,24)}' +
  'const pixel=[...ctx.getImageData(8,8,1,1).data];if(pixel[3]===0 && ++attempts<60){requestAnimationFrame(draw);return}' +
  'window.result={feature:supported,mode:supported?"drawable":"fallback",pixel};}catch(e){' +
  'if(supported && ++attempts<60){requestAnimationFrame(draw);return}window.result={error:e.name};}}' +
  'requestAnimationFrame(draw)})();</script>';
const site = createServer((req, res) => {
  if (req.url !== '/') return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(fixture);
});
site.listen(0, '127.0.0.1');
await once(site, 'listening');

async function poll(action) {
  for (let i = 0; i < 60; i++) {
    const value = await action();
    if (value) return value;
    await sleep(100);
  }
  throw new Error('Expected browser observation did not arrive');
}
async function check(binary, version, feature, provider) {
  const home = await mkdtemp(join(tmpdir(), 'chvm html comparison '));
  const child = spawn(binary, ['--headless=new', '--no-first-run', '--disable-background-networking',
    '--remote-debugging-port=0', '--user-data-dir=' + home, 'about:blank'],
  { stdio: 'ignore' });
  const exited = once(child, 'exit');
  let ws;
  try {
    const portFile = await poll(async () => readFile(join(home, 'DevToolsActivePort'), 'utf8').catch(e => {
      if (e.code === 'ENOENT') return '';
      throw e;
    }));
    const port = Number(portFile.split('\n')[0]);
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
    const base = '127.0.0.1:' + port;
    const info = await fetch('http://' + base + '/json/version', { signal: AbortSignal.timeout(3000) }).then(r => r.json());
    assert.equal(info.Browser, 'Chrome/' + version);
    const url = new URL(info.webSocketDebuggerUrl);
    assert.equal(url.origin, 'ws://' + base);
    assert.ok(url.pathname.startsWith('/devtools/browser/'));
    ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    let sequence = 0;
    function send(method, params = {}, sessionId) {
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => {
          ws.removeEventListener('message', onMessage);
          reject(new Error('Browser command timed out: ' + method));
        }, 3000);
        function onMessage(event) {
          const r = JSON.parse(event.data);
          if (r.id !== id) return;
          clearTimeout(timer);
          ws.removeEventListener('message', onMessage);
          if (r.error) reject(new Error(r.error.message));
          else resolve(r.result);
        }
        ws.addEventListener('message', onMessage);
        ws.send(JSON.stringify({ id, method, params, sessionId }));
      });
    }
    async function evaluate(url, expression, accept) {
      const { targetId } = await send('Target.createTarget', { url });
      try {
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
        return await poll(async () => {
          const { result } = await send('Runtime.evaluate', { expression, returnByValue: true }, sessionId);
          return accept(result.value) ? result.value : null;
        });
      } finally {
        await send('Target.closeTarget', { targetId });
      }
    }
    await evaluate('chrome://sandbox/', "document.body?.innerText ?? ''", s => /You are adequately sandboxed/i.test(s));
    const observation = await evaluate('http://127.0.0.1:' + site.address().port + '/', 'window.result ?? null', Boolean);
    assert.deepEqual(observation, { feature, mode: feature ? 'drawable' : 'fallback', pixel: [32,160,96,255] });
    console.log(JSON.stringify({ provider, liveVersion: version, host: 'ubuntu-22.04-x64', ...observation, sandbox: 'active' }));
  } finally {
    ws?.close();
    child.kill();
    await exited;
    await rm(home, { force: true, recursive: true, maxRetries: 3, retryDelay: 100 });
  }
}
try {
  assert.notEqual(process.getuid(), 0);
  assert.equal(process.arch, 'x64');
  assert.equal(process.argv.length, 4);
  await check(process.argv[2], '156.0.8078.80', false, 'official-cft-supplied');
  await check(process.argv[3], '158.0.8127.107', true, 'chrome-for-testing-managed');
} finally {
  site.closeAllConnections();
  site.close();
}
