# Published chvm, Playwright Test and Cypress

This example installs **chvm 1.7.1 from npm** and uses it to install one full Chrome for Testing build: **158.0.8127.107**. It uses **Playwright Test 1.65.0** and **Cypress 16.5.0** with Node **22.22.0** on a non-root **Ubuntu 22.04 x64** host. No chvm source checkout, build, or maintainer dependencies are used by the example.

Copy this whole directory to an empty directory on that host, then run:

```sh
npm ci --ignore-scripts
npm run e2e
```

For one runner, use `npm run e2e:playwright` or `npm run e2e:cypress`. Both need network access to fetch the locked npm packages and Chrome on the first run; Cypress also fetches its own pinned Electron runner binary. The example creates a disposable browser home and per-runner profiles and serves one page on `127.0.0.1`. It cleans up the temporary home at the end.

To use the locator in your own shell setup after installing the same artifact:

```sh
./node_modules/.bin/chvm install 158.0.8127.107 --provider chrome-for-testing
CHROME="$(./node_modules/.bin/chvm which 158.0.8127.107 --provider chrome-for-testing)"
export LAB_CHROME="$CHROME"
```

Keep the quotes: the path can contain spaces. [The Playwright config](playwright.config.cjs) uses that path as `use.launchOptions.executablePath` with Chromium sandboxing enabled. [The Cypress setup](cypress.config.cjs) passes the same path as a single `--browser` argument via [the launcher](run.mjs) and retains a small set of target-browser startup options. Both run the actual CLI. They verify the executable, full running version, architecture, browser sandbox and a click-triggered loopback request. Cypress's separate Electron harness uses [its own upstream Linux launch policy](https://github.com/cypress-io/cypress/blob/v16.5.0/cli/lib/exec/spawn.ts#L160-L166); the hook and the sandbox check apply to the target Chrome, not that Electron process.

This is one pinned test combination on one host. It does not claim support for other browsers, operating systems, architectures, runner versions or hosts whose stock security policy blocks this browser.
