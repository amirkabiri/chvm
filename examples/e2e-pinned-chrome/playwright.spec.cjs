const { realpath } = require('node:fs/promises');
const { test, expect } = require('@playwright/test');

test('pinned chvm Chrome renders and handles a loopback interaction', async ({ browser, context, page }) => {
  const version = process.env.LAB_CHROME_VERSION;
  const origin = process.env.LAB_ORIGIN;
  const cdp = await browser.newBrowserCDPSession();
  const build = await cdp.send('Browser.getVersion');
  const { arguments: args } = await cdp.send('Browser.getBrowserCommandLine');
  expect(build.product.split('/').at(-1)).toBe(version);
  expect(await realpath(args[0])).toBe(await realpath(process.env.LAB_CHROME));

  await context.route(/^https?:\/\//, route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
  );
  await page.goto('/');
  const button = page.getByRole('button', { name: 'Run check' });
  expect(await button.evaluate(node => node.getBoundingClientRect().width)).toBe(137);
  await button.click();
  await expect(page.locator('#status')).toHaveText('Loopback interaction passed');

  await expect.poll(() => page.evaluate(() => window.canvasObservation)).toEqual({
    mode: process.env.LAB_CANVAS_MODE, pixel: [32, 160, 96, 255],
  });

  const hints = await page.evaluate(() => navigator.userAgentData.getHighEntropyValues(
    ['architecture', 'bitness', 'fullVersionList']
  ));
  expect(hints.architecture).toBe('x86');
  expect(hints.bitness).toBe('64');
  expect(hints.fullVersionList.filter(row => ['Chromium', 'Google Chrome'].includes(row.brand))
    .map(row => row.version)).toContain(version);

  const sandbox = await context.newPage();
  await sandbox.goto('chrome://sandbox/');
  await expect(sandbox.locator('body')).toContainText('You are adequately sandboxed');
  console.log('Playwright Test checked live Chrome ' + version + ' x64, click, layout and sandbox');
});
