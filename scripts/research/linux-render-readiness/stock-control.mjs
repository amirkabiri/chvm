// Inert local page control for the stock Ubuntu 24.04 Chrome package.
// Observer adapted from the reviewed #473 CfT loopback and sandbox control.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { join } from 'node:path';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const MAX_CDP_BYTES = 4 * 1024 * 1024;

function selectRenderer(events, broker, frame, url) {
  const commits = events.filter(event => event.pid === broker &&
    event.name === 'FrameCommittedInBrowser' && event.args?.data?.frame === frame &&
    event.args.data.url === url && event.args.data.isInPrimaryMainFrame === true);
  assert.equal(commits.length, 1, 'Expected one nonce-bound main-frame commit');
  const commit = commits[0];
  const pid = commit.args.data.processId;
  assert.ok(Number.isSafeInteger(pid) && pid > 1 && pid !== broker, 'Invalid traced renderer PID');
  return pid;
}

function testSelector() {
  const make = (broker, frame, url, pid) => ({
    pid: broker, name: 'FrameCommittedInBrowser',
    args: { data: { frame, url, processId: pid, isInPrimaryMainFrame: true } },
  });
  const url = 'http://127.0.0.1:1/fixture/synthetic';
  const positive = make(100, 'frame', url, 101);
  assert.equal(selectRenderer([positive], 100, 'frame', url), 101);
  assert.throws(() => selectRenderer([make(999, 'frame', url, 101)], 100, 'frame', url));
  assert.throws(() => selectRenderer([make(100, 'other', url, 101)], 100, 'frame', url));
  assert.throws(() => selectRenderer([make(100, 'frame', url + '-wrong', 101)], 100, 'frame', url));
  assert.throws(() => selectRenderer([positive, make(100, 'frame', url, 102)], 100, 'frame', url));
  assert.throws(() => selectRenderer([make(100, 'frame', url, 100)], 100, 'frame', url));
}

function cannotConnect(address) {
  return new Promise((resolve, reject) => {
    // These reserved, numeric test-net destinations cannot resolve to public services.
    const socket = createConnection({ host: address, port: 9 });
    socket.setTimeout(2_000);
    socket.once('connect', () => { socket.destroy(); reject(new Error('Unexpected non-loopback reachability')); });
    socket.once('timeout', () => { socket.destroy(); reject(new Error('No explicit non-loopback denial')); });
    socket.once('error', error => {
      if (['ENETUNREACH', 'EHOSTUNREACH', 'EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(error.code)) resolve();
      else reject(new Error('Unexpected non-loopback probe result'));
    });
  });
}

async function requireIsolation(hostNet) {
  assert.notEqual(process.getuid(), 0, 'Refuse browser execution as root');
  const ownNet = readlinkSync('/proc/self/ns/net');
  assert.notEqual(ownNet, hostNet, 'Network namespace was not separated');
  const ip = (...args) => JSON.parse(execFileSync('/usr/sbin/ip', ['-j', ...args], { encoding: 'utf8' }));
  const links = ip('link', 'show');
  assert.equal(links.length, 1);
  assert.equal(links[0].ifname, 'lo');
  assert.ok(links[0].flags.includes('UP'));
  for (const family of ['-4', '-6']) {
    assert.ok(ip(family, 'route', 'show', 'table', 'all').every(route =>
      route.dev === 'lo' && route.dst !== 'default'), 'Non-loopback route present');
  }
  await Promise.all([cannotConnect('203.0.113.1'), cannotConnect('2001:db8::1')]);
  return ownNet;
}

function proc(pid) {
  const fieldLine = readFileSync('/proc/' + pid + '/stat', 'utf8');
  const fields = fieldLine.slice(fieldLine.lastIndexOf(') ') + 2).trim().split(/\s+/);
  assert.match(fields[19], /^\d+$/, 'Invalid process start time');
  const info = new Map(readFileSync('/proc/' + pid + '/status', 'utf8').split('\n')
    .filter(line => line.includes(':')).map(line => {
      const colon = line.indexOf(':');
      return [line.slice(0, colon), line.slice(colon + 1).trim()];
    }));
  return { ppid: Number(fields[1]), start: fields[19], info };
}

function descendsFrom(pid, broker) {
  const visited = new Set();
  for (let cursor = pid; cursor > 1 && visited.size < 20; cursor = proc(cursor).ppid) {
    if (visited.has(cursor)) return false;
    if (cursor === broker && cursor !== pid) return true;
    visited.add(cursor);
  }
  return false;
}

function cdp(child) {
  let pending = Buffer.alloc(0);
  let total = 0;
  let next = 0;
  let failure;
  const waiting = new Map();
  const events = [];
  let traceComplete;
  function stop(error) {
    failure ??= error;
    for (const accept of waiting.values()) accept.reject(failure);
    waiting.clear();
  }
  child.once('error', () => stop(new Error('Supported browser did not spawn')));
  child.once('exit', () => stop(new Error('Supported browser exited before readiness')));
  child.stdio[3].on('error', () => stop(new Error('DevTools send pipe failed')));
  child.stdio[4].on('error', () => stop(new Error('DevTools receive pipe failed')));
  child.stdio[4].on('data', chunk => {
    if (failure) return;
    total += chunk.length;
    if (total > MAX_CDP_BYTES) return stop(new Error('DevTools output exceeded its bound'));
    pending = Buffer.concat([pending, chunk]);
    while (pending.includes(0)) {
      const end = pending.indexOf(0);
      let data;
      try { data = JSON.parse(pending.subarray(0, end).toString('utf8')); }
      catch { return stop(new Error('Invalid DevTools frame')); }
      pending = pending.subarray(end + 1);
      if (data.id !== undefined && waiting.has(data.id)) {
        const { resolve, reject, method } = waiting.get(data.id);
        waiting.delete(data.id);
        if (data.error) reject(new Error('DevTools command failed: ' + method));
        else resolve(data.result);
      } else if (data.method === 'Tracing.dataCollected') {
        for (const event of data.params.value) {
          if (event.name === 'FrameCommittedInBrowser') events.push(event);
        }
        if (events.length > 100) return stop(new Error('Too many browser commit events'));
      } else if (data.method === 'Tracing.tracingComplete') {
        traceComplete = data.params;
      }
    }
  });
  function call(method, params = {}, sessionId) {
    if (failure) return Promise.reject(failure);
    const id = ++next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error('DevTools timeout: ' + method));
      }, 9_000);
      waiting.set(id, {
        method,
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  }
  async function traceResult() {
    for (let i = 0; traceComplete === undefined && i < 75; i++) {
      if (failure) throw failure;
      await sleep(100);
    }
    assert.ok(traceComplete && traceComplete.dataLossOccurred === false, 'Missing or lossy browser trace');
    return events;
  }
  return { call, traceResult };
}

async function probe(root, hostNet, expectedVersion, expectedHash, mode = 'headless') {
  assert.ok(mode === 'headless' || mode === 'gui', 'Unknown stock fixture mode');
  assert.match(expectedVersion, /^\d+\.\d+\.\d+\.\d+$/, 'Missing exact stock package version');
  assert.match(expectedHash, /^[a-f0-9]{64}$/, 'Missing stock executable digest');
  const network = await requireIsolation(hostNet);
  console.log(JSON.stringify({ externalIsolation: true }));
  testSelector();

  const launcher = '/usr/bin/google-chrome';
  const binary = '/opt/google/chrome/chrome';
  assert.equal(realpathSync(launcher), '/opt/google/chrome/google-chrome');
  assert.equal(realpathSync(binary), binary);
  const digest = () => execFileSync('/usr/bin/sha256sum', ['--', binary], { encoding: 'utf8' }).split(/\s+/)[0];
  assert.equal(digest(), expectedHash, 'Stock binary changed between admission and launch');
  const token = randomUUID().replaceAll('-', '');
  const route = '/fixture/' + token;
  let requests = 0;
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== route || requests !== 0) {
      res.writeHead(404).end();
      return;
    }
    requests++;
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      'Cache-Control': 'no-store',
    }).end('<!doctype html><meta charset="utf-8"><title>Trusted local fixture</title>' +
      '<div id="fixture" data-token="' + token + '" style="width:137px">ready</div>');
  });
  server.requestTimeout = 3_000;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + route;
  const displayEnv = {};
  if (mode === 'gui') {
    assert.match(process.env.DISPLAY ?? '', /^:\d+$/, 'Require a local Xvfb display');
    const authority = realpathSync(process.env.XAUTHORITY ?? '');
    assert.ok(authority.startsWith(realpathSync(root) + '/'), 'Xauthority must be inside the private fixture');
    Object.assign(displayEnv, { DISPLAY: process.env.DISPLAY, XAUTHORITY: authority });
  }
  console.log(JSON.stringify({ fixtureMode: mode }));
  const child = spawn(launcher, [
    ...(mode === 'headless' ? ['--headless=new'] : []), '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--user-data-dir=' + join(root, 'profile'), 'about:blank',
  ], {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
    env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', HOME: root, ...displayEnv },
    detached: true,
  });
  const dev = cdp(child);
  try {
    const { product } = await dev.call('Browser.getVersion');
    assert.equal(product.split('/').at(-1), expectedVersion, 'Wrong supported browser version');
    const broker = child.pid;
    const brokerBefore = proc(broker);
    assert.equal(readlinkSync('/proc/' + broker + '/ns/net'), network);
    assert.equal(readlinkSync('/proc/' + broker + '/exe'), binary);
    console.log(JSON.stringify({ exactLiveProduct: expectedVersion }));

    const { targetId } = await dev.call('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await dev.call('Target.attachToTarget', { targetId, flatten: true });
    await dev.call('Page.enable', {}, sessionId);
    await dev.call('Page.bringToFront', {}, sessionId);
    await dev.call('Tracing.start', {
      traceConfig: {
        includedCategories: ['disabled-by-default-devtools.timeline'], excludedCategories: ['*'],
        recordMode: 'recordUntilFull', traceBufferSizeInKb: 1024,
      },
      transferMode: 'ReportEvents',
    }, sessionId);
    const navigation = await dev.call('Page.navigate', { url }, sessionId);
    assert.ok(navigation.frameId && !navigation.errorText);
    let tree;
    for (let i = 0; i < 25; i++) {
      tree = (await dev.call('Page.getFrameTree', {}, sessionId)).frameTree.frame;
      if (tree.url === url) break;
      await sleep(100);
    }
    assert.equal(tree.url, url);
    assert.equal(tree.id, navigation.frameId);
    const frame = await dev.call('Runtime.evaluate', {
      expression: 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {' +
        'const item = document.getElementById("fixture");' +
        'resolve({ token: item?.dataset.token, width: item?.getBoundingClientRect().width, url: location.href });' +
        '})))', returnByValue: true, awaitPromise: true,
    }, sessionId);
    assert.deepEqual(frame.result.value, { token, width: 137, url });
    assert.equal(requests, 1);
    console.log(JSON.stringify({ trustedLoopbackRender: true, width: 137, frames: 2 }));

    await dev.call('Tracing.end', {}, sessionId);
    const events = await dev.traceResult();
    const renderer = selectRenderer(events, broker, navigation.frameId, url);
    const before = proc(renderer);
    const { processInfo } = await dev.call('SystemInfo.getProcessInfo');
    assert.ok(processInfo.some(p => p.id === renderer && p.type === 'renderer'));
    assert.ok(descendsFrom(renderer, broker));
    const after = proc(renderer);
    assert.equal(after.start, before.start);
    const brokerAfter = proc(broker);
    assert.equal(brokerAfter.start, brokerBefore.start);
    assert.equal(readlinkSync('/proc/' + broker + '/exe'), binary);
    console.log(JSON.stringify({ liveRendererIdentity: true, committedFrameMatchesTrace: true }));

    const filters = item => {
      const count = item.info.get('Seccomp_filters');
      assert.match(count, /^\d+$/);
      return Number(count);
    };
    for (const observed of [before, after]) {
      assert.equal(observed.info.get('NoNewPrivs'), '1');
      assert.equal(observed.info.get('Seccomp'), '2');
      assert.ok(filters(observed) > filters(brokerAfter));
    }
    assert.equal(digest(), expectedHash, 'Stock binary changed during the control');
    console.log(JSON.stringify({ rendererNoNewPrivs: true, rendererSeccomp: true, additionalFilter: true }));
  } finally {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      try { process.kill(-child.pid, 'SIGTERM'); } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
      await Promise.race([once(child, 'exit'), sleep(2_000)]);
      if (child.exitCode === null && child.signalCode === null) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
      }
    }
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

if (process.argv[2] === '--self-test') {
  testSelector();
  console.log('Trace nonce, process, frame and ambiguity controls passed');
} else {
  await probe(...process.argv.slice(2));
}
