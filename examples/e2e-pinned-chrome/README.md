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

### Playwright Test

Use a non-root Ubuntu 22.04 x64 host with Node.js 22.24.0. On GitHub Actions, set `runs-on: ubuntu-22.04`; `ubuntu-latest` is not the tested runner.

This standalone recipe uses project-local packages. It does not need Cypress, `playwright install`, or the demo’s `LAB_*` variables. Copy [the standalone config](playwright.standalone.config.cjs) to your project root and [the sample spec](standalone-playwright/browser.spec.cjs) to `standalone-playwright/browser.spec.cjs`. Run these commands from the project root:

```sh
npm install --save-dev --save-exact --ignore-scripts @playwright/test@1.65.0 chvm@1.8.0
./node_modules/.bin/chvm install 158.0.8127.107 --provider chrome-for-testing
./node_modules/.bin/playwright test --config=playwright.standalone.config.cjs
```

The config resolves the exact installed build, keeps its sandbox enabled, and fails rather than falling back to another browser. [CI verified this recipe](https://github.com/amirkabiri/chvm/actions/runs/48981521172/job/150655264198) in a blank project: missing install, exact running Chrome, sandbox, and loopback render. To use an existing test directory, change `testDir` and keep the locator and launch options.

### Cypress

For a single-browser check, use the same non-root Ubuntu 22.04 x64 host and Node.js 22.24.0. Copy [the launcher](run.mjs), [Cypress config](cypress.config.cjs), [fixture](fixture.html), and [spec](interaction.cy.js) into a blank npm project. From that directory:

```sh
npm init -y
npm install --save-dev --save-exact --ignore-scripts cypress@16.5.0 chvm@1.8.0
node run.mjs cypress-single
```

This downloads only Chrome for Testing `158.0.8127.107` and the pinned Cypress runner; it does not install Playwright or Chrome 156. The launcher uses disposable browser storage, passes the exact executable as one `--browser` argument, and checks the running version, sandbox and local interaction before cleaning up. Its temporary caches are not reused across invocations. Cypress’s separate Electron harness follows [its own Linux launch policy](https://github.com/cypress-io/cypress/blob/v16.5.0/cli/lib/exec/spawn.ts#L160-L166).

These are exact test pairings on one host. [Cypress officially supports its most recent three browser majors](https://docs.cypress.io/app/references/launching-browsers#browser-versions-supported); an observed pass is not an upstream promise to support older Chrome builds. Use historical binaries only for controlled tests. Other browser, OS, architecture, and runner combinations are not implied.
