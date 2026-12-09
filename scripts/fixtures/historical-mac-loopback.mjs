import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const pins = Object.freeze({ arm108: '108.0.5306.0', arm92: '92.0.4506.0', intel50: '50.0.2661.0' });
const choices = Object.keys(pins).join('|');
const maxBody = 4096;

export async function startHistoricalMacFixture(candidate) {
  assert.ok(Object.hasOwn(pins, candidate), 'Choose ' + choices);
  const expected = pins[candidate];
  const nonce = randomBytes(18).toString('hex');
  const path = '/fixture/' + nonce;
  let port;
  let resolveEvidence;
  let accepted = false;
  const evidence = new Promise(resolve => { resolveEvidence = resolve; });
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Connection', 'close');
    const authority = '127.0.0.1:' + port;
    if (req.headers.host !== authority ||
        (req.headers.origin !== undefined && req.headers.origin !== 'http://' + authority)) {
      res.writeHead(400).end();
      return;
    }
    if (req.method === 'GET' && req.url === path) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Security-Policy', `default-src 'none'; connect-src 'self'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'`);
      // Use only syntax and APIs appropriate to the pinned legacy versions.
      res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Local Chromium fixture</title>
<style nonce="${nonce}">#probe{display:block;width:120px}</style><body><div id="probe">Local fixture</div>
<script nonce="${nonce}">(function(){
  var node=document.getElementById('probe');
  node.textContent='chvm local fixture rendered';
  window.requestAnimationFrame(function(){
    var request=new XMLHttpRequest();
    request.open('POST', ${JSON.stringify(path + '/evidence')}, true);
    request.setRequestHeader('Content-Type', 'application/json');
    request.send(JSON.stringify({width:node.getBoundingClientRect().width, text:node.textContent, agent:navigator.userAgent}));
  });
})();</script></body></html>`);
      return;
    }
    if (req.method !== 'POST' || req.url !== path + '/evidence') {
      res.writeHead(404).end();
      return;
    }
    if (!/^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/i.test(req.headers['content-type'] ?? '')) {
      res.writeHead(415).end();
      return;
    }
    let bytes = 0;
    const chunks = [];
    req.on('error', () => res.destroy());
    req.on('data', chunk => {
      bytes += chunk.byteLength;
      if (bytes > maxBody) {
        if (!res.writableEnded) res.writeHead(413).end();
      } else {
        chunks.push(chunk);
      }
    });
    req.on('end', () => {
      if (res.writableEnded) return;
      if (accepted) {
        res.writeHead(409).end();
        return;
      }
      let data;
      try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { res.writeHead(400).end(); return; }
      if (data?.width !== 120 || data?.text !== 'chvm local fixture rendered'
          || typeof data?.agent !== 'string' || data.agent.length > 1024) {
        res.writeHead(422).end();
        return;
      }
      const products = [...data.agent.matchAll(/(?:^|\s)(HeadlessChrome|Chrome)\/(\d+\.\d+\.\d+\.\d+)(?=\s|$)/g)];
      if (products.length !== 1 || (candidate === 'intel50' && products[0][1] !== 'Chrome')) {
        res.writeHead(422).end();
        return;
      }
      const version = products[0][2];
      // The M108 control may report only its milestone. Keep the observed version as-is.
      if (version !== expected && !(candidate === 'arm108' && version === '108.0.0.0')) { res.writeHead(422).end(); return; }
      accepted = true;
      res.once('finish', () => resolveEvidence({ candidate, width: data.width, reportedVersion: version }));
      res.writeHead(204).end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  port = address.port;
  return {
    url: 'http://127.0.0.1:' + port + path,
    evidence,
    close: () => new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!Object.hasOwn(pins, process.argv[2]) || process.argv.length !== 3) {
    console.error('Usage: node scripts/fixtures/historical-mac-loopback.mjs ' + choices);
    process.exitCode = 1;
  } else {
    const fixture = await startHistoricalMacFixture(process.argv[2]);
    console.log('Local fixture only. This does not launch a browser or isolate a guest.');
    console.log(fixture.url);
    let timer;
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('No matching fixture report within 90 seconds.')), 90_000);
      });
      console.log(JSON.stringify(await Promise.race([fixture.evidence, deadline])));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    } finally {
      clearTimeout(timer);
      await fixture.close();
    }
  }
}
