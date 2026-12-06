import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { colorMixMarkup, colorMixStyles, validateColorMix } from './fixtures/native-color-mix.mjs';

const [consumerArg] = process.argv.slice(2);
assert.ok(consumerArg);
assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
assert.equal(process.env.RUNNER_ARCH, 'ARM64');
const consumer = await realpath(consumerArg);
const require = createRequire(join(consumer, 'package.json'));
assert.equal(require('playwright-core/package.json').version, '1.53.2');
const { chromium } = require('playwright-core');
const cli = join(consumer, 'node_modules/.bin/chvm');
const executable = await realpath(execFileSync(cli, ['which', '1465706'], { encoding: 'utf8' }).trim());
const installation = await realpath(join(process.env.CHVM_HOME, 'installs'));
assert.equal(executable, resolve(installation, '138.0.7204.185.app/Contents/MacOS/Chromium'));
assert.equal(execFileSync('/usr/bin/lipo', ['-archs', executable], { encoding: 'utf8' }).trim(), 'arm64');

const profile = await mkdtemp(join(tmpdir(), 'chvm-playwright-profile-'));
const web = createServer((req, res) => {
  if (req.method !== 'GET' || req.url !== '/fixture') {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
  }).end('<!doctype html><style>' + colorMixStyles +
    '#width {width:120px}</style><button id="width">Click fixture</button>' + colorMixMarkup);
});
const proxy = createServer((_req, res) => res.writeHead(403).end());
proxy.on('connect', (_req, socket) => socket.destroy());
function listen(server) {
  return new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => ok(server.address().port));
  });
}
let browser;
try {
  const pagePort = await listen(web);
  const proxyPort = await listen(proxy);
  const args = [
    '--headless=new', '--remote-debugging-pipe',
    '--user-data-dir=' + profile, '--no-startup-window',
    '--enable-automation', '--no-first-run', '--no-default-browser-check',
    '--proxy-server=http://127.0.0.1:' + proxyPort,
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ];
  // Playwright's default flags are not the browser's defaults. Use an
  // allowlist and a private pipe instead of starting a listening CDP server.
  browser = await chromium.launch({
    executablePath: executable,
    ignoreDefaultArgs: true, args, headless: true, chromiumSandbox: true,
    timeout: 25_000,
  });
  assert.equal(browser.version(), '138.0.7204.0');
  const cdp = await browser.newBrowserCDPSession();
  const command = await cdp.send('Browser.getBrowserCommandLine');
  assert.equal(await realpath(command.arguments[0]), executable);
  for (const arg of args) assert.ok(command.arguments.includes(arg), 'Missing launch argument');
  // Chromium's unattended headless initialization appends noerrdialogs.
  // Its empty built-in flag boundary markers also appear in the live argv.
  const ownFlags = ['--noerrdialogs', '--flag-switches-begin', '--flag-switches-end'];
  const unexpected = command.arguments.slice(1).filter(arg =>
    !args.includes(arg) && !ownFlags.includes(arg));
  assert.equal(unexpected.length, 0, 'Unexpected browser arguments: ' +
    unexpected.map(arg => arg.split('=')[0]).join(', '));
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const url = 'http://127.0.0.1:' + pagePort + '/fixture';
  await page.route('**/*', route => route.request().url() === url ? route.continue() : route.abort());
  const response = await page.goto(url, { timeout: 15_000 });
  assert.equal(response?.status(), 200);
  await page.evaluate(() => document.querySelector('#width').addEventListener('click',
    evt => { evt.target.dataset.clicked = 'yes'; }, { once: true }));
  const button = page.locator('#width');
  await button.click({ timeout: 5000 });
  assert.equal(await button.getAttribute('data-clicked'), 'yes');
  assert.equal((await button.boundingBox())?.width, 120);
  const colors = await page.evaluate(() => ({
    supported: CSS.supports('background-color', 'color-mix(in srgb, #204060 50%, white)'),
    ...Object.fromEntries(['modern', 'fallback', 'literal', 'unstyled'].map(
      id => [id, getComputedStyle(document.getElementById(id)).backgroundColor])),
  }));
  validateColorMix(colors, true);
  console.log(JSON.stringify({ playwright: '1.53.2', chromium: browser.version(),
    chvmRevision: '1465706', arm64: true, launchAllowlist: true, width: 120,
    clicked: true, colors }, null, 2));
} finally {
  try { await browser?.close(); } finally {
    web.closeAllConnections();
    proxy.closeAllConnections();
    web.close();
    proxy.close();
    await rm(profile, { recursive: true, force: true });
  }
}
