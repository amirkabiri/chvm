const assert = require('node:assert/strict');
const { defineConfig } = require('@playwright/test');

const { LAB_CHROME, LAB_ORIGIN, LAB_PROFILE, LAB_DENY_PROXY } = process.env;
assert.ok(LAB_CHROME && LAB_ORIGIN && LAB_PROFILE && LAB_DENY_PROXY, 'Run npm run e2e:playwright');
module.exports = defineConfig({
  testDir: '.',
  testMatch: 'playwright.spec.cjs',
  reporter: 'list',
  workers: 1,
  retries: 0,
  use: {
    browserName: 'chromium',
    baseURL: LAB_ORIGIN,
    launchOptions: {
      executablePath: LAB_CHROME,
      chromiumSandbox: true,
      // Keep the browser's security defaults instead of runner default switches.
      ignoreDefaultArgs: true,
      args: [
        '--headless=new',
        '--remote-debugging-pipe',
        '--enable-automation',
        '--user-data-dir=' + LAB_PROFILE,
        '--no-first-run',
        '--proxy-server=' + LAB_DENY_PROXY,
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
        'about:blank',
      ],
    },
  },
});
