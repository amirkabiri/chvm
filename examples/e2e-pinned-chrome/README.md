# Published chvm, Playwright Test and Cypress

This example installs **chvm 1.8.0 from npm**, then installs two full Chrome for Testing builds: **156.0.8078.80** and **158.0.8127.107**. It uses **Playwright Test 1.65.0** and **Cypress 16.5.0** with Node **22.24.0** on a non-root **Ubuntu 22.04 x64** host. No chvm source checkout, build, or maintainer dependencies are used by the example.

Copy this whole directory to an empty directory on that host, then run:

```sh
npm ci --ignore-scripts
npm run e2e
```

For one runner, use `npm run e2e:playwright` or `npm run e2e:cypress`. Both need network access to fetch the locked npm packages and Chrome on the first run; Cypress also fetches its own pinned Electron runner binary. The first pass downloads about 409 MB of Chrome archives, plus npm and runner dependencies. [Managed CI](https://github.com/amirkabiri/chvm/actions/runs/47573367436) separately measured a warm install and locator under 0.2 seconds per build, versus 4–5 seconds cold on that runner. Those timings exclude npm and the test runner. The example compares the same local page in both browsers: Chrome 156 draws a canvas fallback, while Chrome 158 uses native HTML-in-Canvas. Both must produce the same pixel. A second pass reuses the installs with fresh profiles; the example removes its disposable browser home and cache after both passes.

## Require native HTML-in-Canvas

From this repository example directory (not the quickstart ZIP), after `npm ci --ignore-scripts`, run:

```sh
node strict-canvas-repro.mjs
```

The same requirement, **native HTML-in-Canvas drawing**, fails on Chrome 156 (fallback) and passes on Chrome 158 (native). This is a synthetic frontend test, not a claim that the fallback is a browser bug. The script prints the result of that requirement for each build and replay. A zero exit means the known fail/pass matrix was reproduced. Missing browser evidence, launch failure, or a different result exits nonzero instead of being counted as the expected fail. The unchanged Playwright checks verify the exact managed binary, live version, sandbox, loopback click, layout, and pixel first.

Downloads inherit your proxy environment, including both bypass variable spellings (`NO_PROXY` and `no_proxy`). Cypress resolves download proxies using [its own rules](https://docs.cypress.io/app/references/proxy-configuration#how-cypress-selects-a-proxy). Only the local test runs use the example's loopback-only bypass list.

## Use the managed browser in your own project

To use the locator in your own shell setup after installing the same artifact:

```sh
./node_modules/.bin/chvm install 158.0.8127.107 --provider chrome-for-testing
CHROME="$(./node_modules/.bin/chvm which 158.0.8127.107 --provider chrome-for-testing)"
export LAB_CHROME="$CHROME"
```

Keep the quotes: the path can contain spaces. [The Playwright config](playwright.config.cjs) uses that path as `use.launchOptions.executablePath` with Chromium sandboxing enabled. [The Cypress setup](cypress.config.cjs) passes the same path as a single `--browser` argument via [the launcher](run.mjs) and retains a small set of target-browser startup options. Both run the actual CLI. They verify the executable, full running version, architecture, browser sandbox and a click-triggered loopback request. Cypress's separate Electron harness uses [its own upstream Linux launch policy](https://github.com/cypress-io/cypress/blob/v16.5.0/cli/lib/exec/spawn.ts#L160-L166); the hook and the sandbox check apply to the target Chrome, not that Electron process.

These are exact test pairings on one host. [Cypress officially supports its most recent three browser majors](https://docs.cypress.io/app/references/launching-browsers#browser-versions-supported); an observed pass is not an upstream promise to support older Chrome builds. Use historical binaries only for controlled tests. Other browser, OS, architecture, and runner combinations are not implied.
