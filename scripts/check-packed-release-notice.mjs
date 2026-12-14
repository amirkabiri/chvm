// Linux or stock macOS proof; no package scripts or production registry traffic.
// Start with a fresh build ("npm run build").
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile,
} from 'node:fs/promises';
import { createServer as httpServer } from 'node:http';
import { createServer as httpsServer } from 'node:https';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

assert.ok(
  ['linux', 'darwin'].includes(process.platform),
  'This fixture needs independent POSIX PTYs for stdin, stdout, and stderr.'
);
const exec = promisify(execFile);
const fixture = await mkdtemp(join(tmpdir(), 'chvm-notice-pack-'));
const servers = [];
const sockets = new Set();
const host = 'registry.npmjs.org';
const originRequests = [];
const tunnels = [];
const hidden = '--__chvm_release_notice_worker_v1';

// Three independent PTYs preserve both all-isTTY and stdout/stderr separation.
const ptyHarness = `
import errno, json, os, pty, selectors, subprocess, sys, time
pairs = [pty.openpty() for _ in range(3)]
p = subprocess.Popen(sys.argv[1:], stdin=pairs[0][1], stdout=pairs[1][1],
                     stderr=pairs[2][1], start_new_session=True)
for _, slave in pairs:
    os.close(slave)
sel = selectors.DefaultSelector()
for i in (1, 2):
    sel.register(pairs[i][0], selectors.EVENT_READ, i)
chunks = [b'', b'', b'']
deadline = time.monotonic() + 4
try:
    while sel.get_map():
        left = deadline - time.monotonic()
        if left <= 0:
            raise RuntimeError("packed parent did not close its PTYs")
        for item, _ in sel.select(left):
            try:
                data = os.read(item.fd, 65536)
            except OSError as err:
                if err.errno != errno.EIO:
                    raise
                data = b''
            if data:
                chunks[item.data] += data
            else:
                sel.unregister(item.fd)
    result = p.wait(timeout=max(deadline - time.monotonic(), 0.01))
    print(json.dumps({"status": result, "stdout": chunks[1].decode(),
                      "stderr": chunks[2].decode()}))
finally:
    for master, _ in pairs:
        os.close(master)
    if p.poll() is None:
        p.kill()
        p.wait()
`;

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
async function until(get, label, bound = 4000) {
  const deadline = Date.now() + bound;
  for (;;) {
    const value = await get();
    if (value) return value;
    assert.ok(Date.now() < deadline, label);
    await sleep(20);
  }
}
async function state(home) {
  try {
    return JSON.parse(
      await readFile(join(home, '.release-notice', 'state.json'), 'utf8')
    );
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

try {
  const localBin = join(fixture, 'node_modules', '.bin', 'chvm');
  const manifest = join(fixture, 'package.json');
  const npmEnv = {
    PATH: process.env.PATH,
    HOME: fixture,
    npm_config_cache: join(fixture, 'npm-cache'),
    npm_config_userconfig: join(fixture, 'npmrc'),
  };
  const [pack] = JSON.parse(
    execFileSync(
      'npm',
      [
        'pack',
        '--ignore-scripts',
        '--offline',
        '--json',
        '--pack-destination',
        fixture,
      ],
      { encoding: 'utf8', env: npmEnv }
    )
  );
  await writeFile(
    manifest,
    '{"name":"release-notice-fixture","private":true}\n'
  );
  execFileSync(
    'npm',
    [
      'install',
      '--offline',
      '--ignore-scripts',
      '--no-save',
      '--no-audit',
      '--no-fund',
      '--no-package-lock',
      '--prefix',
      fixture,
      join(fixture, pack.filename),
    ],
    { cwd: fixture, stdio: 'pipe', env: npmEnv }
  );
  const version = JSON.parse(
    await readFile(
      join(fixture, 'node_modules', 'chvm', 'package.json'),
      'utf8'
    )
  ).version;
  const next = String(Number(version.split('.')[0]) + 1) + '.0.0';
  const banner = 'A newer chvm (' + next + ') is available. Run chvm upgrade.';
  const certPath = join(fixture, 'fixture.pem');
  const keyPath = join(fixture, 'fixture.key');
  const opensslConfig = join(fixture, 'fixture-tls.cnf');
  // Apple's stock LibreSSL and OpenSSL both support this form.
  await writeFile(
    opensslConfig,
    [
      '[req]',
      'prompt = no',
      'distinguished_name = subject',
      'x509_extensions = tls',
      '[subject]',
      'CN = ' + host,
      '[tls]',
      'basicConstraints = critical,CA:TRUE',
      'subjectAltName = DNS:' + host,
      '',
    ].join('\n')
  );
  execFileSync(
    process.platform === 'darwin' ? '/usr/bin/openssl' : 'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-config',
      opensslConfig,
      '-keyout',
      keyPath,
      '-out',
      certPath,
    ],
    { stdio: 'pipe' }
  );
  const originPort = await listen(
    httpsServer(
      {
        key: await readFile(keyPath),
        cert: await readFile(certPath),
      },
      (req, res) => {
        const delivery = {
          method: req.method,
          url: req.url,
          headers: req.headers,
          res,
          closed: false,
        };
        originRequests.push(delivery);
        res.once('close', () => {
          delivery.closed = true;
        });
      }
    )
  );
  const expectedProxyAuth =
    'Basic ' + Buffer.from('fixture-user:fixture-password').toString('base64');
  const proxy = httpServer((_req, res) => res.writeHead(405).end());
  proxy.on('connect', (req, socket, initial) => {
    tunnels.push({ target: req.url, auth: req.headers['proxy-authorization'] });
    if (
      req.url !== host + ':443' ||
      req.headers['proxy-authorization'] !== expectedProxyAuth
    ) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const upstream = connect({ host: '127.0.0.1', port: originPort });
    track(upstream);
    socket.on('error', () => upstream.destroy());
    socket.on('close', () => upstream.destroy());
    upstream.on('error', () => socket.destroy());
    upstream.on('close', () => socket.destroy());
    upstream.once('connect', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (initial.length) upstream.write(initial);
      upstream.pipe(socket).pipe(upstream);
    });
  });
  const proxyPort = await listen(proxy);
  const proxyUrl =
    'http://fixture-user:fixture-password@127.0.0.1:' + proxyPort;
  const environment = (home, overrides = {}) => ({
    PATH: process.env.PATH,
    HOME: fixture,
    LANG: 'C.UTF-8',
    TERM: 'xterm-256color',
    NO_COLOR: '1',
    ALL_PROXY: proxyUrl,
    CHVM_HOME: home,
    NODE_EXTRA_CA_CERTS: certPath,
    NPM_TOKEN: 'fixture-auth-never sent',
    ...overrides,
  });
  const terminal = async (
    argv,
    home,
    overrides,
    bin = localBin,
    prefix = []
  ) => {
    const result = await exec(
      'python3',
      ['-c', ptyHarness, bin, ...prefix, ...argv],
      {
        cwd: fixture,
        timeout: 6500,
        env: environment(home, overrides),
      }
    );
    assert.equal(result.stderr, '');
    return JSON.parse(result.stdout);
  };

  const home = join(fixture, 'active-home');
  const started = performance.now();
  const initial = await terminal([], home);
  const elapsed = Math.round(performance.now() - started);
  assert.equal(initial.status, 0);
  assert.match(initial.stdout, /^Usage: chvm/m);
  assert.equal(initial.stderr, '');
  // The test server has not answered and will not answer until the packed
  // parent has closed both pipes. The 4s PTY deadline guards inherited fds.
  const delivery = await until(
    () => originRequests[0],
    'background GET was never observed'
  );
  assert.equal(delivery.closed, false, 'worker timed out before parent exit');
  assert.equal((await state(home)).cached, undefined);
  assert.deepEqual(tunnels, [
    { target: host + ':443', auth: expectedProxyAuth },
  ]);
  assert.equal(delivery.method, 'GET');
  assert.equal(delivery.url, '/-/package/chvm/dist-tags');
  assert.equal(delivery.headers['user-agent'], 'chvm');
  for (const name of [
    'authorization',
    'cookie',
    'proxy-authorization',
    'referer',
  ])
    assert.equal(delivery.headers[name], undefined);

  const { attempt } = await state(home);
  const replay = await terminal([hidden, attempt.ticket], home);
  assert.deepEqual(replay, { status: 0, stdout: '', stderr: '' });
  assert.equal(originRequests.length, 1);
  assert.equal(attempt.pending, false);

  delivery.res.writeHead(200, { 'Content-Type': 'application/json' });
  delivery.res.end(JSON.stringify({ latest: next }));
  await until(
    async () => (await state(home))?.cached?.latest === next,
    'cache not updated'
  );

  const machine = await terminal(['ls', '--json'], home);
  assert.equal(machine.status, 0);
  assert.doesNotThrow(() => JSON.parse(machine.stdout));
  assert.equal(machine.stderr, '');
  const later = await terminal([], home);
  assert.equal(later.status, 0);
  assert.equal(later.stdout, initial.stdout);
  assert.equal(later.stderr.trim(), banner);
  const colored = await terminal([], home, { NO_COLOR: '' });
  assert.equal(colored.status, 0);
  assert.equal(colored.stdout, initial.stdout);
  assert.equal(colored.stderr.trim(), `\x1b[33m${banner}\x1b[39m`);
  const forcedPlain = await terminal([], home, { NO_COLOR: '', FORCE_COLOR: '0' });
  assert.equal(forcedPlain.status, 0);
  assert.equal(forcedPlain.stdout, initial.stdout);
  assert.equal(forcedPlain.stderr.trim(), banner);
  const cachePath = join(home, '.release-notice', 'state.json');
  const legacy = { ...(await state(home)), shown: next };
  const legacyBytes = JSON.stringify(legacy);
  await writeFile(cachePath, legacyBytes);
  const repeated = await terminal([], home);
  assert.equal(repeated.status, 0);
  assert.equal(repeated.stdout, initial.stdout);
  assert.equal(repeated.stderr.trim(), banner);
  assert.equal(await readFile(cachePath, 'utf8'), legacyBytes);
  assert.equal(
    (await terminal([], home, { CHVM_DISABLE_UPDATE_CHECK: '1' })).stderr,
    ''
  );
  await writeFile(cachePath, JSON.stringify({
    ...legacy,
    cached: { ...legacy.cached, latest: version },
  }));
  assert.equal((await terminal([], home)).stderr, '');
  assert.equal(originRequests.length, 1);
  console.log('Packed bare command repeated the cached notice and stopped at the installed version.');
  console.log(
    'Packed parent exited in ' +
      elapsed +
      'ms before the registry response; later bare stderr only.'
  );

  for (const [label, args, overrides] of [
    ['opt-out', [], { CHVM_DISABLE_UPDATE_CHECK: '1' }],
    ['CI', [], { CI: 'true' }],
    ['offline npm', [], { NPM_CONFIG_OFFLINE: 'true' }],
    ['version', ['--version'], {}],
    ['help', ['--help'], {}],
    ['listing', ['ls', '--json'], {}],
    ['detect', ['detect', '--json'], {}],
    ['which', ['which', '999', '--json'], {}],
    ['upgrade help', ['upgrade', '--help'], {}],
    ['invalid ticket', [hidden, randomUUID()], {}],
  ]) {
    const bypass = join(fixture, 'bypass-' + label);
    await mkdir(bypass);
    const result = await terminal(args, bypass, overrides);
    assert.ok(
      !result.stderr.includes(banner) && !result.stdout.includes(banner)
    );
    assert.equal(await state(bypass), undefined, label);
  }
  const pipeHome = join(fixture, 'piped');
  const pipe = await exec(localBin, [], {
    env: environment(pipeHome),
    timeout: 4000,
  });
  assert.equal(pipe.stderr, '');
  assert.match(pipe.stdout, /^Usage: chvm/m);
  assert.equal(await state(pipeHome), undefined);
  assert.equal(originRequests.length, 1);

  // Do not prepare a state file or use the registry if stdout/PTY checks are
  // off. Multiple true terminals still reserve at most one worker.
  const concurrentHome = join(fixture, 'concurrent');
  const outcomes = await Promise.all(
    Array.from({ length: 4 }, () => terminal([], concurrentHome))
  );
  for (const outcome of outcomes) {
    assert.equal(outcome.status, 0);
    assert.equal(outcome.stderr, '');
  }
  const hanging = await until(
    () => originRequests[1],
    'concurrent fixture did not schedule'
  );
  await until(
    () => hanging.closed,
    'stalled detached worker did not exit',
    5600
  );
  assert.equal((await state(concurrentHome)).cached, undefined);
  assert.equal(originRequests.length, 2);

  const untrustedHome = join(fixture, 'untrusted-tls');
  const requestsBefore = originRequests.length;
  const tunnelsBefore = tunnels.length;
  const untrusted = await terminal([], untrustedHome, {
    NODE_EXTRA_CA_CERTS: '',
  });
  assert.equal(untrusted.status, 0);
  assert.equal(untrusted.stderr, '');
  await until(
    () => tunnels.length === tunnelsBefore + 1,
    'TLS trust fixture never attempted'
  );
  await until(
    async () => (await state(untrustedHome))?.attempt?.pending === false,
    'no ticket consumption'
  );
  assert.equal(originRequests.length, requestsBefore, 'TLS was not enforced');
  assert.equal((await state(untrustedHome)).cached, undefined);
  // The parsed update hook also schedules opportunistically, but its
  // command output contains no notice even when an observation is already cached.
  const updateHome = join(fixture, 'cached-browser-update');
  await mkdir(updateHome);
  const platformCatalog =
    process.platform === 'darwin'
      ? process.arch === 'arm64'
        ? 'mac_arm'
        : 'mac'
      : process.arch === 'x64'
        ? 'linux_x64'
        : /^(?:arm|arm64)$/.test(process.arch)
          ? 'linux_arm'
          : 'linux';
  await writeFile(
    join(updateHome, 'available.' + platformCatalog + '.json'),
    '[{"version":"123.0.0.1","channel":"Stable","chromium_main_branch_position":123}]'
  );
  const beforeUpdate = originRequests.length;
  const update = await terminal(['update'], updateHome);
  assert.equal(update.status, 0);
  assert.match(update.stdout, /Using cached list/);
  assert.equal(update.stderr, '');
  const fromUpdate = await until(
    () => originRequests[beforeUpdate],
    'parsed command did not schedule'
  );
  fromUpdate.res.writeHead(200, { 'Content-Type': 'application/json' });
  fromUpdate.res.end(JSON.stringify({ latest: next }));
  await until(
    async () => (await state(updateHome))?.cached?.latest === next,
    'update cache not observed'
  );
  assert.equal((await terminal(['update'], updateHome)).stderr, '');
  assert.equal((await terminal([], updateHome)).stderr.trim(), banner);
  assert.equal(originRequests.length, beforeUpdate + 1);

  // Disguise the exact packed CLI as a temporary npm exec copy and as a
  // lexical cache alias of the regular install. Neither may suggest upgrade
  // or spend the eligible refresh window.
  const installedRoot = join(fixture, 'node_modules', 'chvm');
  const copyParent = join(fixture, '_npx', 'copy', 'node_modules');
  const copyRoot = join(copyParent, 'chvm');
  const aliasParent = join(fixture, '_npx', 'alias', 'node_modules');
  const aliasRoot = join(aliasParent, 'chvm');
  await mkdir(copyParent, { recursive: true });
  await cp(installedRoot, copyRoot, { recursive: true });
  await mkdir(aliasParent, { recursive: true });
  await symlink(installedRoot, aliasRoot, 'dir');
  const beforeTemporary = originRequests.length;
  for (const [label, root] of [
    ['copy', copyRoot],
    ['alias', aliasRoot],
  ]) {
    const temporaryHome = join(fixture, 'temporary-' + label);
    const noticeDir = join(temporaryHome, '.release-notice');
    await mkdir(noticeDir, { recursive: true, mode: 0o700 });
    const checked = Date.now();
    const seed = JSON.stringify({
      schema: 1,
      attempt: { started: checked - 660_000, ticket: randomUUID(), pending: false },
      cached: { latest: next, checked },
    });
    const temporaryCache = join(noticeDir, 'state.json');
    await writeFile(temporaryCache, seed, { mode: 0o600 });
    const temporaryEntry = join(root, 'dist', 'cli.cjs');
    const temporary = await terminal(
      [], temporaryHome, {}, process.execPath, [temporaryEntry]
    );
    assert.equal(temporary.status, 0, label);
    assert.equal(temporary.stdout, initial.stdout, label);
    assert.equal(temporary.stderr, '', label);
    assert.equal(await readFile(temporaryCache, 'utf8'), seed, label);
    const catalog = 'available.' + platformCatalog + '.json';
    await cp(join(updateHome, catalog), join(temporaryHome, catalog));
    const temporaryUpdate = await terminal(
      ['update'], temporaryHome, {}, process.execPath, [temporaryEntry]
    );
    assert.equal(temporaryUpdate.status, 0, label);
    assert.match(temporaryUpdate.stdout, /Using cached list/, label);
    assert.equal(temporaryUpdate.stderr, '', label);
    assert.equal(await readFile(temporaryCache, 'utf8'), seed, label);
  }
  assert.equal(originRequests.length, beforeTemporary);
  console.log('Packed temporary copies suppressed the banner and did not reserve a refresh.');

  // Independently prove the existing opt-in asynchronous parser is used for
  // ordinary invocations but never for a worker. The preload is process-local
  // (not inherited by workers) and prevents any live Sentry request.
  const parserMarker = join(fixture, 'parser-marker');
  const forbidSentry = join(fixture, 'forbid-sentry.cjs');
  await writeFile(
    forbidSentry,
    `
const fs = require('node:fs');
const mark = text => fs.appendFileSync(${JSON.stringify(parserMarker)}, text);
const add = process.once;
process.once = function(type, ...args) {
  if (type === 'uncaughtException') mark('reporting-parser' + String.fromCharCode(10));
  return add.call(this, type, ...args);
};
require('node:https').request = () => {
  mark('unexpected-live-transport' + String.fromCharCode(10));
  throw new Error('Fixture blocks all live HTTPS in the parent');
};
`
  );
  const reportingEnv = {
    CHVM_ERROR_REPORTING: '1',
    NO_PROXY: 'o4504731452833792.ingest.us.sentry.io',
  };
  const withReporting = args =>
    terminal(args, updateHome, reportingEnv, process.execPath, [
      '--require',
      forbidSentry,
      localBin,
    ]);
  const ordinaryReporting = await withReporting(['update']);
  assert.equal(ordinaryReporting.status, 0);
  assert.match(ordinaryReporting.stdout, /Using cached list/);
  assert.equal(ordinaryReporting.stderr, '');
  const workerReporting = await withReporting([
    hidden,
    (await state(updateHome)).attempt.ticket,
  ]);
  assert.deepEqual(workerReporting, { status: 0, stdout: '', stderr: '' });
  assert.equal(await readFile(parserMarker, 'utf8'), 'reporting-parser\n');
  assert.equal(originRequests.length, beforeUpdate + 1);

  // Prove the shipped npm global symlink also resolves to the exact CLI entry.
  const prefix = join(fixture, 'global prefix');
  execFileSync(
    'npm',
    [
      'install',
      '--global',
      '--offline',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--prefix',
      prefix,
      join(fixture, pack.filename),
    ],
    { cwd: fixture, stdio: 'pipe', env: npmEnv }
  );
  const beforeGlobal = originRequests.length;
  const globalHome = join(fixture, 'notice global home');
  const globalBin = join(prefix, 'bin', 'chvm');
  const firstGlobal = await terminal([], globalHome, {}, globalBin);
  assert.equal(firstGlobal.status, 0);
  assert.equal(firstGlobal.stderr, '');
  const globalGet = await until(
    () => originRequests[beforeGlobal],
    'global shim did not schedule'
  );
  globalGet.res.writeHead(200, { 'Content-Type': 'application/json' });
  globalGet.res.end(JSON.stringify({ latest: next }));
  await until(
    async () => (await state(globalHome))?.cached?.latest === next,
    'global cache not observed'
  );
  assert.equal(
    (await terminal([], globalHome, {}, globalBin)).stderr.trim(),
    banner
  );

  console.log(
    'Verified PTY vs. pipes, quiet offline/CI commands, no replay, one worker on contention, bounded abort, and TLS rejection.'
  );
} finally {
  for (const socket of sockets) socket.destroy();
  await Promise.all(
    servers.map(server => new Promise(resolve => server.close(resolve)))
  );
  await rm(fixture, { recursive: true, force: true });
}
