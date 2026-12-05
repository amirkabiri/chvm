import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer as createHttp } from 'node:http';
import { createServer as createTcp } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cwd = dirname(fileURLToPath(import.meta.url));
const chvm = join(cwd, 'node_modules', '.bin', 'chvm');
const playwright = join(cwd, 'node_modules', '.bin', 'playwright');
const cypress = join(cwd, 'node_modules', '.bin', 'cypress');
const chvmVersion = '1.7.1';
const browserVersion = '158.0.8127.107';
assert.equal(process.platform, 'linux');
assert.equal(process.arch, 'x64');
assert.equal(process.version, 'v22.22.0');
assert.notEqual(process.getuid(), 0);
const selected = process.argv[2] ?? 'all';
assert.ok(['all', 'playwright', 'cypress'].includes(selected));
const runners = selected === 'all' ? ['playwright', 'cypress'] : [selected];

const page = [
  '<!doctype html><meta charset="utf-8"><title>Pinned browser fixture</title>',
  '<style>button { box-sizing: border-box; width:137px; }</style>',
  '<button type="button">Run check</button><output id="status">Idle</output>',
  '<script>',
  'document.querySelector("button").addEventListener("click", async () => {',
  '  const response = await fetch("/result", { method:"POST" });',
  '  document.querySelector("output").textContent = await response.text();',
  '});',
  '</script>',
].join('\n');

let clicks = 0;
const fixture = createHttp((req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(page);
  } else if (req.method === 'POST' && req.url === '/result') {
    clicks++;
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Loopback interaction passed');
  } else {
    res.writeHead(404).end();
  }
});
const denyProxy = createTcp(socket => socket.destroy());

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

async function run(command, args, env, timeout) {
  const child = spawn(command, args, { cwd, env, stdio: 'inherit', signal: AbortSignal.timeout(timeout) });
  const [status, signal] = await once(child, 'exit');
  assert.equal(status, 0, basename(command) + ' failed' + (signal ? ': ' + signal : ''));
}

function basename(command) {
  return command.slice(command.lastIndexOf('/') + 1);
}

const work = await mkdtemp(join(tmpdir(), 'chvm example '));
try {
  const env = { ...process.env, CHVM_HOME: join(work, 'browser home with spaces') };
  assert.equal(execFileSync(chvm, ['--version'], { cwd, env, encoding: 'utf8' }).trim(), chvmVersion);
  await run(chvm, ['install', browserVersion, '--provider', 'chrome-for-testing'], env, 360_000);
  const browser = execFileSync(chvm, ['which', browserVersion, '--provider', 'chrome-for-testing'], {
    cwd, env, encoding: 'utf8', timeout: 10_000,
  }).trimEnd();
  const home = await realpath(env.CHVM_HOME);
  assert.equal(browser, join(home, 'providers', 'chrome-for-testing', 'linux64',
    browserVersion, 'chrome-linux64', 'chrome'));
  console.log('Published chvm ' + chvmVersion + ' located ' + browser);
  const fixtureEnv = {
    ...env,
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
    LAB_CHROME: browser,
    LAB_CHROME_VERSION: browserVersion,
    LAB_ORIGIN: await listen(fixture),
    LAB_DENY_PROXY: await listen(denyProxy),
    LAB_PROFILE: join(work, 'Playwright profile'),
    XDG_CONFIG_HOME: join(work, 'config'),
    XDG_CACHE_HOME: join(work, 'cache'),
    CYPRESS_CACHE_FOLDER: join(work, 'Cypress executable cache'),
  };
  await Promise.all([fixtureEnv.XDG_CONFIG_HOME, fixtureEnv.XDG_CACHE_HOME].map(path => mkdir(path)));
  for (const runner of runners) {
    const before = clicks;
    if (runner === 'playwright') {
      await run(playwright, ['test', '--config', 'playwright.config.cjs'], fixtureEnv, 90_000);
    } else {
      await run(cypress, ['install'], fixtureEnv, 240_000);
      await run(cypress, ['run', '--e2e', '--headless', '--browser', browser], fixtureEnv, 150_000);
    }
    assert.equal(clicks - before, 1, runner + ' must deliver one click-triggered POST');
    console.log(JSON.stringify({ runner, chvmVersion, browserVersion, layoutWidth: 137, postCount: 1 }));
  }
} finally {
  fixture.closeAllConnections();
  fixture.close();
  denyProxy.close();
  await rm(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
}
