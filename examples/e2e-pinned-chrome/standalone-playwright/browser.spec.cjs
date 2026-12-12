const { createServer } = require('node:http');
const { test, expect } = require('@playwright/test');

test('project-local locator starts the exact sandboxed Chrome', async ({ browser, page, context }) => {
  const cdp = await browser.newBrowserCDPSession();
  expect((await cdp.send('Browser.getVersion')).product.split('/').at(-1)).toBe('158.0.8127.107');
  const sandbox = await context.newPage();
  await sandbox.goto('chrome://sandbox/');
  await expect(sandbox.locator('body')).toContainText('You are adequately sandboxed');
  const server = createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
    response.end('<!doctype html><button style="width:137px">Managed Chrome</button>');
  });
  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    await context.route(/^https?:\/\//, route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
    );
    await page.goto(origin);
    const button = page.getByRole('button', { name: 'Managed Chrome' });
    await expect(button).toBeVisible();
    expect(await button.evaluate(el => el.offsetWidth)).toBe(137);
    console.log('Standalone Playwright verified exact Chrome 158.0.8127.107, sandbox and local render');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
