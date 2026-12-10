// Research-only: run an exact published npm archive against a held loopback reply.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer as httpServer } from 'node:http';
import { createServer as httpsServer } from 'node:https';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
const exec = promisify(execFile);
const packageVersion = '1.16.1';
const integrity = 'gd69I//wOVQlwz+v8TuiVk6TFQMlqd329JVjQQPdkj26R3ttiQ38vtLKVCf9qd9lp67B0P5lkvcSmVxYZLgWJw==';
const host = 'registry.npmjs.org';
const fixture = await mkdtemp(join(tmpdir(), 'chvm notice '));
const conpty = resolve(process.env.RUNNER_TEMP, 'chvm-conpty.exe');
const openssl = resolve(process.env.CHVM_TEST_OPENSSL);
const sockets = new Set();
const servers = [];
const requests = [];
const tunnels = [];

function track(socket) {
  sockets.add(socket);
  socket.on('error', () => socket.destroy());
  socket.once('close', () => sockets.delete(socket));
}
async function listen(server) {
  servers.push(server);
  server.on('connection', track);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}
async function until(get, label) {
  const end = performance.now() + 4000;
  while (performance.now() < end) {
    const value = await get();
    if (value) return value;
    await sleep(20);
  }
  assert.fail(label);
}
async function state(home) {
  try {
    return JSON.parse(await readFile(join(home, '.release-notice', 'state.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
function screen(stdout) {
  return stdout.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r/g, '');
}

try {
  const osEnv = Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => /^(systemroot|windir)$/i.test(name)));
  const response = await fetch('https://' + host + '/chvm/-/chvm-' + packageVersion + '.tgz', {
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  });
  assert.equal(response.status, 200);
  const chunks = [];
  let received = 0;
  for await (const chunk of response.body) {
    received += chunk.length;
    assert.ok(received <= 264175, 'Unexpected archive length');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, received);
  assert.equal(bytes.length, 264175);
  assert.equal(createHash('sha512').update(bytes).digest('base64'), integrity);
  const archive = join(fixture, 'chvm.tgz');
  await writeFile(archive, bytes);
  await writeFile(join(fixture, 'package.json'), '{"name":"chvm-windows-fixture","private":true}\n');
  const npm = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  await access(npm);
  await exec(process.execPath, [
    npm, 'install', '--offline', '--ignore-scripts', '--no-save', '--no-audit',
    '--no-fund', '--no-package-lock', archive,
  ], {
    cwd: fixture,
    env: {
      ...osEnv,
      PATH: dirname(process.execPath),
      TEMP: fixture,
      TMP: fixture,
      USERPROFILE: fixture,
      APPDATA: fixture,
      LOCALAPPDATA: fixture,
      npm_config_cache: join(fixture, 'npm-cache'),
      npm_config_userconfig: join(fixture, 'npmrc'),
      npm_config_globalconfig: join(fixture, 'global-npmrc'),
    },
    timeout: 20000,
  });
  const cli = join(fixture, 'node_modules', 'chvm', 'dist', 'cli.cjs');
  await access(cli);
  const version = await exec(process.execPath, [cli, '--version'], { env: osEnv, cwd: fixture });
  assert.equal(version.stdout.trim(), packageVersion);

  const cert = join(fixture, 'ca.pem');
  const key = join(fixture, 'key.pem');
  const config = join(fixture, 'tls.cnf');
  await writeFile(config, [
    '[req]', 'prompt = no', 'distinguished_name = subject', 'x509_extensions = tls',
    '[subject]', 'CN = ' + host, '[tls]', 'basicConstraints = critical,CA:TRUE',
    'subjectAltName = DNS:' + host, '',
  ].join('\n'));
  await exec(openssl, [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-config', config, '-keyout', key, '-out', cert,
  ], { cwd: fixture, timeout: 10000 });
  const originPort = await listen(httpsServer({
    cert: await readFile(cert),
    key: await readFile(key),
  }, (req, res) => {
    const record = { method: req.method, url: req.url, headers: req.headers, res, closed: false };
    requests.push(record);
    res.once('close', () => { record.closed = true; });
  }));
  const proxy = httpServer((_req, res) => res.writeHead(405).end());
  proxy.on('connect', (req, socket, initial) => {
    tunnels.push(req.url);
    if (req.url !== host + ':443' || req.headers['proxy-authorization']) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const upstream = connect({ host: '127.0.0.1', port: originPort });
    track(upstream);
    socket.once('close', () => upstream.destroy());
    upstream.once('close', () => socket.destroy());
    upstream.once('connect', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (initial.length) upstream.write(initial);
      upstream.pipe(socket).pipe(upstream);
    });
  });
  const proxyPort = await listen(proxy);
  const env = home => ({
    ...osEnv,
    NO_COLOR: '1',
    ALL_PROXY: 'http://127.0.0.1:' + proxyPort,
    NODE_EXTRA_CA_CERTS: cert,
    CHVM_HOME: home,
  });
  const terminal = async home => {
    const { stdout, stderr } = await exec(conpty, [process.execPath, cli], {
      env: env(home), cwd: fixture, timeout: 6500,
    });
    assert.equal(stderr, '');
    return screen(stdout);
  };

  const home = join(fixture, 'interactive home');
  const banner = 'A newer chvm (2.0.0) is available. Run chvm upgrade.';
  const start = performance.now();
  const first = await terminal(home);
  const elapsed = Math.round(performance.now() - start);
  assert.match(first, /Usage: chvm/);
  assert.ok(!first.includes(banner));
  const pending = await until(() => requests[0], 'No background GET');
  assert.equal(pending.closed, false, 'The reply was no longer open after parent exit');
  assert.equal((await state(home))?.cached, undefined);
  assert.equal(pending.method, 'GET');
  assert.equal(pending.url, '/-/package/chvm/dist-tags');
  assert.equal(pending.headers['user-agent'], 'chvm');
  for (const header of ['authorization', 'cookie', 'proxy-authorization', 'referer'])
    assert.equal(pending.headers[header], undefined);

  pending.res.writeHead(200, { 'Content-Type': 'application/json' });
  pending.res.end('{"latest":"2.0.0"}');
  await until(async () => (await state(home))?.cached?.latest === '2.0.0', 'No cached result');
  const second = await terminal(home);
  assert.match(second, /Usage: chvm/);
  assert.equal(second.split(banner).length, 2);
  assert.ok(!(await terminal(home)).includes(banner));

  const pipeHome = join(fixture, 'pipe home');
  const pipe = await exec(process.execPath, [cli], {
    env: env(pipeHome), cwd: fixture, timeout: 6000,
  });
  assert.match(pipe.stdout, /^Usage: chvm/m);
  assert.equal(pipe.stderr, '');
  assert.equal(await state(pipeHome), undefined);
  assert.deepEqual(tunnels, [host + ':443']);
  assert.equal(requests.length, 1);
  console.log('Exact 1.16.1: parent and console returned in ' + elapsed +
    'ms while the TLS reply was held; later combined console showed one notice; pipes stayed quiet.');
} finally {
  for (const socket of sockets) socket.destroy();
  await Promise.all(servers.map(server => new Promise(done => server.close(done))));
  await rm(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
