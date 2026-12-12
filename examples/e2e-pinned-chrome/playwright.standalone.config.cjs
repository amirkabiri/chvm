const { execFileSync } = require('node:child_process');
const { realpathSync, statSync } = require('node:fs');
const { isAbsolute, join } = require('node:path');
const { defineConfig } = require('@playwright/test');

const version = '158.0.8127.107';
const provider = 'chrome-for-testing';
const chvm = join(__dirname, 'node_modules', '.bin', 'chvm');
let executablePath;
try {
  const row = JSON.parse(execFileSync(chvm, ['which', version, '--provider', provider, '--json'], {
    cwd: __dirname, encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'],
  }));
  if (row.schemaVersion !== 1 || row.provider !== provider || row.versionLabel !== version ||
      typeof row.executablePath !== 'string' || !isAbsolute(row.executablePath) ||
      !statSync(row.executablePath).isFile()) throw new Error('Unexpected locator result');
  executablePath = realpathSync(row.executablePath);
} catch {
  throw new Error('Install the exact managed Chrome before running Playwright.');
}
module.exports = defineConfig({
  testDir: './standalone-playwright',
  workers: 1,
  use: { browserName: 'chromium', launchOptions: { executablePath, chromiumSandbox: true } },
});
