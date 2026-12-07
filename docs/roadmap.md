# chvm engineering roadmap

## Product direction evidence

- [Who needs chvm and the adoption test](user-needs-and-growth.md)
- [Practices from successful GitHub projects](github-project-benchmark.md)
- [Browser tooling and competitor benchmark](competitor-benchmark.md)

Prioritize reproducing one exact old/new browser difference locally and in CI before expanding providers or building another general browser installer.

chvm helps frontend developers reproduce compatibility and performance issues in old browsers. Show clearly what can be downloaded, what has actually launched, and how to reproduce a result.

## Shipped foundations

| Area | What is verified |
| --- | --- |
| Release confidence | The [release workflow](../.github/workflows/release.yml) runs builds, type checks, the configured offline suite and packed CLI checks on Linux, macOS and Windows. It separately installs the same versioned tarball on all three OSes before trusted npm publication and checks the registry digest. The [1.10.3 run](https://github.com/amirkabiri/chvm/actions/runs/47610588718) passed those gates. |
| Safer core and CI proxies | The TypeScript/npm CLI validates snapshot catalogs and receipts, stages snapshot installs, and pins Chromium revisions across install, locate and open. [Proxy support](cli-guide.md#proxies-in-ci) covers chvm's catalog, metadata and archive requests, not browser or runner traffic. |
| Browser and runner proof | The [coverage table](verified-browser-coverage.md) separates native Chromium snapshot evidence on Apple Silicon macOS and Windows x64 from the two exact managed Chrome for Testing builds verified with pinned Playwright and Cypress on Ubuntu 22.04 x64. Firefox ESR has a bounded Linux x64 preview. Edge and Safari are detected read-only on the listed hosts. |
| Reproductions | The [quickstart](https://amirkabiri.github.io/chvm/) provides downloadable desktop CSS and Linux CI examples. The separate [Windows historical pilot](historical-snapshot-access.md) can install and locate one pinned revision. It does not open the browser or change ordinary catalog selection. |

Catalog listing, download, installation and native render are separate results. Verify runtime with an isolated profile and a trusted local fixture under stock protections. Legacy browsers are not for everyday profiles, personal accounts or untrusted sites.

## Next priorities

| Priority | Work | Acceptance |
| --- | --- | --- |
| P0 · Keep releases reliable | Maintain the exact-package gates and extend the [testing plan](testing-roadmap.md) for concrete regressions or missing recovery coverage. | Failed or missing required checks block the publisher. Record the first failure and match the publicly available bytes to the tested candidate. |
| P0 · Test older Chromium on Apple Silicon | Follow the [historical compatibility plan](apple-silicon-historical-coverage.md). Native ARM64 and Intel via Rosetta are separate tracks; the M50 archive is Intel-only. | After a control render in a disconnected macOS guest, verify each candidate's exact identity, architecture, local render and sandbox behavior. Until then, M92 and M50 remain archive-only and the default catalog stays unchanged. |
| P0 · Finish the core boundaries | Follow the [type-safety decision](type-safety-design.md) and [core design](core-architecture-roadmap.md): narrow internal selectors, validate inputs at their boundaries, and improve install and receipt recovery without changing public selectors or JSON. | Regression tests verify which existing state is preserved and what recovery path the CLI offers. Retain TypeScript/Node/npm; revisit standalone Go only for a measured unmet requirement. |
| P1 · Preserve the CI reproduction | Verify a stock hosted successor before Ubuntu 22.04 runner retirement. Keep [Linux ARM64](https://github.com/amirkabiri/chvm/issues/63) separate from the x64 runner claim. | Both exact managed Chrome builds render the local fixture under the pinned runners with stock protections. Failed or untested combinations remain labeled as such. |
| P1 · Measure adoption | Follow the [adoption roadmap](adoption-roadmap.md). Fix demonstrated first-run friction and test whether existing examples lead to independent successes and repeat use. | Report opt-in, sanitized results separately from npm requests and stars. Build portable replay only if sharing or repeating a reproduction solves a demonstrated problem. |
| P2 · Expand coverage selectively | Use the [Chrome coverage](chrome-coverage-roadmap.md) and [multi-browser](multi-browser-roadmap.md) designs to prioritize a requested target or Firefox lifecycle gap. Keep Edge and Safari discovery-only until a distinct capability is proven. | Verify an official artifact and bounded native evidence for each advertised host. Never substitute Chromium for Chrome or Playwright WebKit for Safari. Rotate representative builds rather than sweeping the full catalog on every run. |

## What would make developers choose chvm

- **Make a browser bug portable.** Prototype `chvm repro` as a small, shareable data file: exact provider artifact identity, expected result and a local fixture reference. It must not store credentials, profiles, private URLs, shell commands, or proprietary fixture content automatically. A teammate can inspect it, fetch the official artifact and reproduce the behavior with a clean profile.
- **Find the regression window.** Once the native smoke path is stable, try a `chvm bisect` for a user-provided local, deterministic compatibility check. Report the last observed passing and first observed failing build, with missing and inconclusive builds explicit. Allow a linear scan when the result is not monotonic; never claim that an untested gap pinpoints a regression.
- **Earn trust with evidence.** Turn the native results into a public machine-generated compatibility matrix linked to CI logs and a ten-minute reproduction walkthrough. Extend the existing CSS and canvas examples only where new evidence improves the reproduction.
- **Measure use, not just stars.** Track aggregate npm downloads, external issues arriving with reproducible fixtures, first-run success in our own smoke tests, and repeat contributor adoption. Avoid default telemetry, artificial stars, and unsolicited outreach. Use these signals to choose the next demonstrated blocker.

## Contributor pull-request intake

This tracks ideas and outcomes, not whether the original PR heads are merge-ready. Thanks to TheAspectDev for #2 and DinonowDev for #4–#10.

| Contribution | Outcome or next decision |
| --- | --- |
| [#2 branch-position resolution](https://github.com/amirkabiri/chvm/pull/2) and [#9 in-process auto-install](https://github.com/amirkabiri/chvm/pull/9) | The current implementation resolves exact revisions and auto-installs in process, with [revision preservation through open](https://github.com/amirkabiri/chvm/pull/42). |
| [#4 wait for the manifest](https://github.com/amirkabiri/chvm/pull/4) and [#5 update --force](https://github.com/amirkabiri/chvm/pull/5) | #4 merged. The [validated refresh](https://github.com/amirkabiri/chvm/pull/22) handles local freshness, forced HTTP revalidation and cache retention on failure. |
| [#8 full versions and revisions in ls](https://github.com/amirkabiri/chvm/pull/8) | [Shipped](https://github.com/amirkabiri/chvm/pull/113): the table distinguishes catalog and recorded revisions; existing JSON is unchanged. |
| [#10 Linux, Intel Mac and Windows ARM](https://github.com/amirkabiri/chvm/pull/10) | Linux x64 coverage arrived through the separate Chrome for Testing preview. Intel Mac and Windows ARM64 are not advertised for managed snapshots; ARM32 and ARM64 need separate artifacts and evidence. |
| [#6 archive cache and --no-cache](https://github.com/amirkabiri/chvm/pull/6) | [Shipped fresh-only snapshot install](https://github.com/amirkabiri/chvm/pull/122): no silent reuse or replacement. Defer a shared archive cache until repeated downloads are a demonstrated blocker and the cache can be verified, bounded and scoped by provider and target. |
| [#7 uninstall --force](https://github.com/amirkabiri/chvm/pull/7) | Scoped removal is shipped; `--force` remains a compatibility flag, not permission to kill processes. Defer busy-process handling until the exact managed launch instance can be identified. Do not use broad command-line matches or PID-only termination. |

## Sources

- [Chrome for Testing](https://developer.chrome.com/docs/automation-and-testing)
- [Mozilla Firefox release archive](https://archive.mozilla.org/pub/firefox/releases/)
- [Apple Safari Technology Preview](https://developer.apple.com/safari/technology-preview/)
- [Semantic-release with GitHub Actions](https://semantic-release.gitbook.io/semantic-release/recipes/ci-configurations/github-actions)
- [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)
