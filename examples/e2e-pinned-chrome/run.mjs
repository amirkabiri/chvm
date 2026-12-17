import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer as createHttp } from 'node:http';
import { createServer as createTcp } from 'node:net';
import { performance } from 'node:perf_hooks';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cwd = dirname(fileURLToPath(import.meta.url));
const chvm = join(cwd, 'node_modules', '.bin', 'chvm');
const playwright = join(cwd, 'node_modules', '.bin', 'playwright');
const cypress = join(cwd, 'node_modules', '.bin', 'cypress');
const { dependencies = {}, devDependencies = {} } = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'));
const chvmVersion = dependencies.chvm ?? devDependencies.chvm;
assert.equal(process.platform, 'linux');
assert.equal(process.arch, 'x64');
assert.equal(process.version, 'v22.24.0');
assert.notEqual(process.getuid(), 0);
const selected = process.argv[2] ?? 'all';
assert.ok(['all', 'playwright', 'cypress', 'cypress-single'].includes(selected));
const singleCypress = selected === 'cypress-single';
const runners = selected === 'all' ? ['playwright', 'cypress'] : [singleCypress ? 'cypress' : selected];
const comparison = singleCypress
  ? { '158.0.8127.107': 'drawable' }
  : { '156.0.8078.80': 'fallback', '158.0.8127.107': 'drawable' };
const phases = singleCypress ? ['first'] : ['first', 'replay'];

const page = await readFile(join(cwd, 'fixture.html'), 'utf8');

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
  const pinned = [];
  for (const [browserVersion, mode] of Object.entries(comparison)) {
    const started = performance.now();
    await run(chvm, ['install', browserVersion, '--provider', 'chrome-for-testing'], env, 360_000);
    const browser = execFileSync(chvm, ['which', browserVersion, '--provider', 'chrome-for-testing'], {
      cwd, env, encoding: 'utf8', timeout: 10_000,
    }).trimEnd();
    assert.equal(browser, join(await realpath(env.CHVM_HOME), 'providers', 'chrome-for-testing', 'linux64',
      browserVersion, 'chrome-linux64', 'chrome'));
    pinned.push({ browserVersion, mode, browser });
    console.log(JSON.stringify({ phase: 'install', browserVersion, elapsedMs: Math.round(performance.now() - started) }));
  }
  const cypressInstallEnv = { ...env, CYPRESS_CACHE_FOLDER: join(work, 'Cypress executable cache') };
  const fixtureEnv = {
    ...cypressInstallEnv,
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
    LAB_ORIGIN: await listen(fixture),
    LAB_DENY_PROXY: await listen(denyProxy),
  };
  const failures = [];
  let cypressReady = true;
  if (runners.includes('cypress')) {
    try {
      await run(cypress, ['install'], cypressInstallEnv, 240_000);
    } catch (error) {
      cypressReady = false;
      failures.push(error);
    }
  }
  for (const phase of phases) {
    for (const { browserVersion, mode, browser } of pinned) {
      for (const runner of runners) {
        if (runner === 'cypress' && !cypressReady) continue;
        const started = performance.now();
        const directory = await mkdtemp(join(work, 'profile '));
        const runnerEnv = {
          ...fixtureEnv,
          LAB_CHROME: browser,
          LAB_CHROME_VERSION: browserVersion,
          LAB_CANVAS_MODE: mode,
          LAB_PROFILE: join(directory, 'Playwright profile'),
          XDG_CONFIG_HOME: join(directory, 'config'),
          XDG_CACHE_HOME: join(directory, 'cache'),
        };
        const before = clicks;
        try {
          await Promise.all([runnerEnv.XDG_CONFIG_HOME, runnerEnv.XDG_CACHE_HOME].map(path => mkdir(path)));
          if (runner === 'playwright') {
            await run(playwright, ['test', '--config', 'playwright.config.cjs'], runnerEnv, 90_000);
          } else {
            await run(cypress, ['run', '--e2e', '--headless', '--browser', browser], runnerEnv, 150_000);
          }
          assert.equal(clicks - before, 1, runner + ' must deliver one click-triggered POST');
          console.log(JSON.stringify({ phase, runner, chvmVersion, browserVersion, mode,
            elapsedMs: Math.round(performance.now() - started), layoutWidth: 137, postCount: 1 }));
        } catch (error) {
          const failure = new Error([phase, runner, browserVersion, error.message].join(' '));
          console.error(failure.message);
          failures.push(failure);
        }
      }
    }
  }
  if (failures.length) throw new AggregateError(failures, 'One or more exact runner combinations failed');
} finally {
  fixture.closeAllConnections();
  fixture.close();
  denyProxy.close();
  await rm(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
}
