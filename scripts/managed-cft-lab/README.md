# Chrome for Testing preview

This preview installs two exact official Chrome for Testing builds on **Linux x64**: `156.0.8078.80` (revision `1706539`) and `158.0.8127.107` (revision `1727472`). The [managed CI workflow](../../.github/workflows/managed-chrome-for-testing.yml) exercises it on Ubuntu 22.04 x64 with Node 22.22.0. The workflow checks cold install and warm locator reuse in the same home, then exercises the HTML-in-Canvas fallback and native paths in fresh browser profiles. Other distributions, versions, operating systems, and architectures are outside this lane.

Use a chvm release containing the preview, or the built package from this branch before it is released. Releases through v1.4.3 do not implement this provider.

```bash
chvm install 156.0.8078.80 --provider chrome-for-testing
chvm which 156.0.8078.80 --provider chrome-for-testing
chvm install 158.0.8127.107 --provider chrome-for-testing
chvm which 158.0.8127.107 --provider chrome-for-testing
```

The locator prints only the absolute executable path, without touching the network. Add `--json` for the versioned result with its provider, version and revision. A disposable `CHVM_HOME` is useful in CI. The preview does not implement provider-specific `open`, `uninstall`, `ls`, `update` or `--no-cache`; the existing Chromium commands and state are not affected.

The installer checks [Google's fixed version catalog](https://googlechromelabs.github.io/chrome-for-testing/158.0.8127.107.json) and the expected archive byte length and SHA-256 before extracting into a separate provider directory. It uses chvm's proxy settings. There is no fallback to another provider or a system browser.

## Runner smoke

The workflow builds and packs chvm, installs that package, and passes the executable returned by `chvm which` to both runners. The [Playwright smoke](run.mjs) and [Cypress configuration](cypress.config.cjs) use this exact executable and a loopback-only fixture. They verify running browser version, layout, a click-triggered request, and Chromium's sandbox status. The Cypress hook removes its default security exceptions for the target Chrome, not for Cypress's own Electron harness.

The isolated fixture lockfile pins Playwright 1.65.0 and Cypress 16.5.0 and their npm dependency tree; these are not dependencies of the published chvm package. The CI result establishes these particular pairings, not compatibility with arbitrary runner versions.

Runner results apply to the tested version pairs, not to all historical versions. [Cypress supports a rolling window of the last three major versions](https://docs.cypress.io/app/references/launching-browsers#browser-versions-supported); a pinned pass is not an upstream support commitment. Use historic builds for controlled fixtures, not general browsing.
