import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';

const version = '158.0.8127.107';
const runner = process.argv[2];
const binary = await realpath(process.env.LAB_CHROME);
assert.equal(process.platform, 'linux');
assert.equal(process.arch, 'x64');
assert.ok(['playwright', 'cypress'].includes(runner));
assert.equal(
  execFileSync(binary, ['--version'], { encoding: 'utf8', timeout: 10_000 }).trim().split(/\s+/).at(-1),
  version,
  'Supplied executable is not the pinned Chrome for Testing'
);

const page = `<!doctype html>
<meta charset="utf-8">
<title>Local runner pairing fixture</title>
<style>button { box-sizing: border-box; width:137px; }</style>
<button type="button">Run check</button><output id="status">Idle</output>
<script>
document.querySelector('button').addEventListener('click', async () => {
  const response = await fetch('/result', { method: 'POST' });
  document.querySelector('output').textContent = await response.text();
});
</script>`;

let clicks = 0;
const server = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(page);
  } else if (req.method === 'POST' && req.url === '/result') {
    clicks++;
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Loopback interaction passed');
  } else {
    res.writeHead(404).end();
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;

try {
  if (runner === 'playwright') {
    const { chromium } = await import('playwright');
    const profile = join(process.cwd(), 'playwright-profile');
    await mkdir(profile);
    const browser = await chromium.launch({
      executablePath: binary,
      chromiumSandbox: true,
      ignoreDefaultArgs: true,
      args: [
        '--headless=new',
        '--remote-debugging-pipe',
        '--user-data-dir=' + profile,
        '--disable-background-networking',
        '--no-first-run',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        'about:blank',
      ],
      timeout: 25_000,
    });
    try {
      assert.equal(browser.version(), version);
      const context = await browser.newContext();
      await context.route(/^https?:\/\//, route => (
        new URL(route.request().url()).origin === base ? route.continue() : route.abort()
      ));
      const target = await context.newPage();
      await target.goto(base, { timeout: 10_000 });
      const button = target.getByRole('button', { name: 'Run check' });
      assert.equal(await button.evaluate(el => el.getBoundingClientRect().width), 137);
      await button.click();
      await target.getByText('Loopback interaction passed', { exact: true }).waitFor({ timeout: 10_000 });
      const diagnostics = await context.newPage();
      await diagnostics.goto('chrome://sandbox/', { timeout: 10_000 });
      assert.match(await diagnostics.locator('body').innerText(), /You are adequately sandboxed/i);
    } finally {
      await browser.close();
    }
  } else {
    const child = spawn(process.execPath, [
      'node_modules/cypress/bin/cypress', 'run', '--e2e', '--headless', '--browser', binary,
    ], {
      stdio: 'inherit',
      env: {
        ...process.env,
        LAB_CHROME: binary,
        LAB_ORIGIN: base,
        LAB_CHROME_VERSION: version,
        DEBUG: 'cypress:server:browsers:chrome,cypress:server:browsers:browser-cri-client,cypress:launcher:browsers',
        CYPRESS_BROWSER_CONNECT_TIMEOUT: '25000',
      },
    });
    const [status] = await once(child, 'exit');
    assert.equal(status, 0, 'Cypress smoke failed');
  }
  assert.equal(clicks, 1, 'Expected one browser click to reach the local server');
  console.log(JSON.stringify({ runner, browserVersion: version, platform: process.platform, arch: process.arch, node: process.version, layoutWidth: 137, clicks }));
} finally {
  server.closeAllConnections();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
