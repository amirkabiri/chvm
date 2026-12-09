import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer as createProxy } from 'node:http';
import { createServer as createOrigin } from 'node:https';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
assert.ok(args.length === 0 || args.length === 3,
  'Usage: node scripts/check-packed-proxy.mjs [<tarball> <expected version> <sha512 integrity>]');
const supplied = args.length === 3 ? args : undefined;
const work = await mkdtemp(join(tmpdir(), 'chvm-packed-proxy-'));
const servers = [];
const sockets = new Set();
const version = [{ version: '123.0.0.1', channel: 'Stable', chromium_main_branch_position: 123 }];
const targetHost = 'raw.githubusercontent.com';
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(?:https?_proxy|all_proxy|no_proxy|node_(?:options|use_env_proxy|extra_ca_certs|tls_reject_unauthorized))$/i.test(key)
));

function track(socket) {
  sockets.add(socket);
  socket.once('close', () => sockets.delete(socket));
}

async function listen(server) {
  servers.push(server);
  server.on('connection', track);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

try {
  const npmEnv = { ...process.env, npm_config_cache: join(work, 'npm-cache') };
  let tarball;
  let expectedVersion;
  if (supplied) {
    const [path, version, integrity] = supplied;
    const bytes = await readFile(resolve(path));
    const digest = createHash('sha512').update(bytes).digest('base64');
    assert.equal(`sha512-${digest}`, integrity, 'Candidate SHA-512 does not match the expected release artifact');
    tarball = join(work, 'release candidate.tgz');
    await writeFile(tarball, bytes, { flag: 'wx' });
    expectedVersion = version;
  } else {
    const [pack] = JSON.parse(execFileSync('npm', [
      'pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', work,
    ], { cwd: project, encoding: 'utf8', env: npmEnv }));
    tarball = join(work, pack.filename);
  }
  await writeFile(join(work, 'package.json'), JSON.stringify({ private: true }));
  execFileSync('npm', [
    'install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', '--no-save', '--no-package-lock', '--prefix', work,
    tarball,
  ], { cwd: work, stdio: 'pipe', env: npmEnv });
  if (supplied) {
    const manifest = JSON.parse(await readFile(join(work, 'node_modules', 'chvm', 'package.json'), 'utf8'));
    assert.equal(manifest.name, 'chvm');
    assert.equal(manifest.version, expectedVersion, 'Installed candidate has an unexpected version');
  }

  const cert = join(work, 'fixture.pem');
  const key = join(work, 'fixture.key');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', `/CN=${targetHost}`, '-addext', `subjectAltName=DNS:${targetHost}`,
    '-keyout', key, '-out', cert,
  ], { stdio: 'pipe' });
  const proxyCert = join(work, 'proxy-fixture.pem');
  const proxyKey = join(work, 'proxy-fixture.key');
  const bothRoots = join(work, 'fixture-roots.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
    '-keyout', proxyKey, '-out', proxyCert,
  ], { stdio: 'pipe' });
  await writeFile(bothRoots, Buffer.concat([await readFile(cert), await readFile(proxyCert)]));
  const preload = join(work, 'block-public-dns.cjs');
  // Misrouting must not contact GitHub or any other public host in this test.
  await writeFile(preload, `
    const dns = require('node:dns');
    const { isIP } = require('node:net');
    const lookup = dns.lookup;
    dns.lookup = (name, ...args) => {
      if (name === 'localhost' || isIP(name)) return lookup(name, ...args);
      const callback = args.at(-1);
      queueMicrotask(() => callback(new Error('Public DNS disabled in loopback fixture')));
    };
  `);
  const home = join(work, 'home');
  const requested = [];
  let redirectLocation;
  let compressedCatalog;
  let catalogLengthOverstatement = 0;
  const received = [];
  const auth = 'Basic ' + Buffer.from('fixture-user:fixture-pass').toString('base64');
  const originPort = await listen(createOrigin({ cert: await readFile(cert), key: await readFile(key) },
    (req, res) => {
      received.push({ url: req.url, cache: req.headers['cache-control'], auth: req.headers['proxy-authorization'] });
      if (redirectLocation) {
        res.writeHead(302, { Location: redirectLocation }).end();
        return;
      }
      if (compressedCatalog) {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Encoding': 'gzip',
          'Content-Length': compressedCatalog.length + catalogLengthOverstatement,
          ...(catalogLengthOverstatement ? { Connection: 'close' } : {}),
        }).end(compressedCatalog);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(version));
    }));
  const rejectOrdinaryRequest = (_req, res) => res.writeHead(405).end();
  const httpProxy = createProxy(rejectOrdinaryRequest);
  const httpsProxy = createOrigin({ cert: await readFile(proxyCert), key: await readFile(proxyKey) }, rejectOrdinaryRequest);
  const tunnel = scheme => (req, socket, initial) => {
    requested.push({ scheme, authority: req.url, auth: req.headers['proxy-authorization'] });
    if (req.url !== `${targetHost}:443` || req.headers['proxy-authorization'] !== auth) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const upstream = connect({ host: '127.0.0.1', port: originPort });
    track(upstream);
    upstream.once('error', () => socket.destroy());
    socket.once('error', () => upstream.destroy());
    upstream.once('connect', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (initial.length) upstream.write(initial);
      upstream.pipe(socket).pipe(upstream);
    });
  };
  httpProxy.on('connect', tunnel('http'));
  httpsProxy.on('connect', tunnel('https'));
  const proxyPort = await listen(httpProxy);
  const secureProxyPort = await listen(httpsProxy);
  const cli = join(work, 'node_modules', '.bin', 'chvm');
  const env = {
    ...cleanEnv,
    ALL_PROXY: `http://fixture-user:fixture-pass@127.0.0.1:${proxyPort}`,
    CHVM_HOME: home,
    NODE_OPTIONS: `--require="${preload}"`,
    NO_COLOR: '1',
  };
  const run = (extraEnv = {}) => promisify(execFile)(cli, ['update', '--force'], {
    cwd: work, env: { ...env, ...extraEnv }, timeout: 10_000,
  });
  // Confirm that the self-signed origin is rejected without the fixture CA.
  await assert.rejects(run(), error =>
    error.code === 1 && /through the configured proxy failed/.test(error.stderr) &&
    !/fixture-user|fixture-pass/.test(error.stderr)
  );
  assert.equal(received.length, 0);
  await run({ NODE_EXTRA_CA_CERTS: cert });
  assert.deepEqual(requested.at(-1), { scheme: 'http', authority: `${targetHost}:443`, auth });
  assert.equal(received.length, 1);
  assert.match(received[0].url, /^\/amirkabiri\/chvm\/.*\/manifest\//);
  assert.equal(received[0].cache, 'no-cache');
  assert.equal(received[0].auth, undefined);
  const manifestFilename = received[0].url.split('/').at(-1);
  assert.match(manifestFilename, /^[a-z][a-z0-9_]*\.json$/);
  const catalog = join(home, 'available.' + manifestFilename);
  assert.deepEqual(JSON.parse(await readFile(catalog, 'utf8')), version);
  const secureProxy = `https://fixture-user:fixture-pass@127.0.0.1:${secureProxyPort}`;
  const proxyCount = requested.length;
  // Trusting the origin alone must not make an untrusted HTTPS proxy work.
  await assert.rejects(run({ ALL_PROXY: secureProxy, NODE_EXTRA_CA_CERTS: cert }), error =>
    error.code === 1 && /through the configured proxy failed/.test(error.stderr) &&
    !/fixture-user|fixture-pass/.test(error.stderr)
  );
  assert.equal(requested.length, proxyCount);
  await run({ ALL_PROXY: secureProxy, NODE_EXTRA_CA_CERTS: bothRoots });
  assert.deepEqual(requested.at(-1), { scheme: 'https', authority: `${targetHost}:443`, auth });
  assert.equal(received.length, 2);

  // A trusted certificate for the origin must still fail proxy IP identity checks.
  const wrongIdentityProxy = createOrigin({
    cert: await readFile(cert), key: await readFile(key),
  }, rejectOrdinaryRequest);
  wrongIdentityProxy.on('connect', tunnel('wrong-identity'));
  const wrongIdentityPort = await listen(wrongIdentityProxy);
  const beforeWrongIdentity = requested.length;
  await assert.rejects(run({
    ALL_PROXY: `https://fixture-user:fixture-pass@127.0.0.1:${wrongIdentityPort}`,
    NODE_EXTRA_CA_CERTS: bothRoots,
  }), error => error.code === 1 && /through the configured proxy failed/.test(error.stderr));
  assert.equal(requested.length, beforeWrongIdentity);
  console.log('Packed chvm rejected a trusted HTTPS proxy certificate with the wrong identity.');

  const priorCatalog = await readFile(catalog);
  // Use a real response stream; no fetch mock or production fixture switch.
  const httpProxyEnv = { NODE_EXTRA_CA_CERTS: cert };
  const expectedRequest = received[0];
  const receivedBeforeGzip = received.length;
  const requestedBeforeGzip = requested.length;
  const expectedTunnel = { scheme: 'http', authority: `${targetHost}:443`, auth };
  compressedCatalog = gzipSync('{"inert-catalog-marker":');
  await assert.rejects(run(httpProxyEnv), error =>
    error.code === 1 && /Invalid Chromium version manifest JSON/.test(error.stderr) &&
    !/inert-catalog-marker/.test(error.stderr)
  );
  assert.deepEqual(received.slice(receivedBeforeGzip), [expectedRequest]);
  assert.deepEqual(requested.slice(requestedBeforeGzip), [expectedTunnel]);
  assert.deepEqual(await readFile(catalog), priorCatalog);

  const recovered = [{ version: '123.0.0.2', channel: 'Stable', chromium_main_branch_position: 124, note: 'café' }];
  const decodedLimit = 4 * 1024 * 1024;
  const payload = Buffer.from(JSON.stringify(recovered));
  const exactDecoded = Buffer.concat([payload, Buffer.alloc(decodedLimit - payload.length, 0x20)]);
  compressedCatalog = gzipSync(Buffer.concat([exactDecoded, Buffer.from(' ')]));
  assert.ok(compressedCatalog.byteLength < 10_000, 'Encoded payload must be well below the decoded limit');
  await assert.rejects(run(httpProxyEnv), error =>
    error.code === 1 && /Chromium catalog download exceeds 4 MiB/.test(error.stderr)
  );
  assert.deepEqual(received.slice(receivedBeforeGzip), [expectedRequest, expectedRequest]);
  assert.deepEqual(requested.slice(requestedBeforeGzip), [expectedTunnel, expectedTunnel]);
  assert.deepEqual(await readFile(catalog), priorCatalog);
  assert.deepEqual((await readdir(home)).filter(name => name.startsWith('.manifest-')), []);

  compressedCatalog = gzipSync(exactDecoded);
  await run(httpProxyEnv);
  assert.deepEqual(received.slice(receivedBeforeGzip), [expectedRequest, expectedRequest, expectedRequest]);
  assert.deepEqual(requested.slice(requestedBeforeGzip), [expectedTunnel, expectedTunnel, expectedTunnel]);
  const recoveredCatalog = await readFile(catalog);
  assert.deepEqual(JSON.parse(recoveredCatalog.toString('utf8')), recovered);
  compressedCatalog = undefined;
  console.log('Packed chvm preserved its catalog after malformed JSON and oversized decoded gzip, then accepted exactly 4 MiB.');

  // The gzip bytes are complete, but the HTTP response ends one byte before
  // its declared length. A complete-looking JSON document is not enough.
  const afterTruncation = [{ version: '123.0.0.3', channel: 'Stable', chromium_main_branch_position: 125 }];
  const receivedBeforeTruncation = received.length;
  const requestedBeforeTruncation = requested.length;
  compressedCatalog = gzipSync(JSON.stringify(afterTruncation));
  catalogLengthOverstatement = 1;
  await assert.rejects(run(httpProxyEnv), error =>
    error.code === 1 && /Failed to update:/.test(error.stderr) &&
    !/fixture-user|fixture-pass/.test(error.stderr)
  );
  assert.deepEqual(received.slice(receivedBeforeTruncation), [expectedRequest]);
  assert.deepEqual(requested.slice(requestedBeforeTruncation), [expectedTunnel]);
  assert.deepEqual(await readFile(catalog), recoveredCatalog);
  assert.deepEqual((await readdir(home)).filter(name => name.startsWith('.manifest-')), []);

  catalogLengthOverstatement = 0;
  await run(httpProxyEnv);
  assert.deepEqual(received.slice(receivedBeforeTruncation), [expectedRequest, expectedRequest]);
  assert.deepEqual(requested.slice(requestedBeforeTruncation), [expectedTunnel, expectedTunnel]);
  const completeCatalog = await readFile(catalog);
  assert.deepEqual(JSON.parse(completeCatalog.toString('utf8')), afterTruncation);
  compressedCatalog = undefined;
  console.log('Packed chvm preserved its cache after a short HTTP response, then accepted the same gzip bytes with complete framing.');

  let insecureHits = 0;
  const insecurePort = await listen(createProxy((_req, res) => {
    insecureHits++;
    res.end('not expected');
  }));
  redirectLocation = `http://127.0.0.1:${insecurePort}/downgrade`;
  await assert.rejects(run({ NODE_EXTRA_CA_CERTS: cert }), error =>
    error.code === 1 && /Refusing an HTTPS-to-HTTP redirect/.test(error.stderr)
  );
  assert.equal(insecureHits, 0);
  assert.deepEqual(await readFile(catalog), completeCatalog);
  console.log(`Packed chvm used HTTP and HTTPS proxies with normal TLS validation (Node ${process.version}).`);
} finally {
  for (const socket of sockets) socket.destroy();
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  await rm(work, { force: true, recursive: true });
}
