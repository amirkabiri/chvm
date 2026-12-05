# chvm engineering roadmap

## Product direction evidence

- [Who needs chvm and the four-week adoption test](user-needs-and-growth.md)
- [Practices from successful GitHub projects](github-project-benchmark.md)
- [Browser tooling and competitor benchmark](competitor-benchmark.md)

Prioritize reproducing one exact old/new browser difference locally and in CI before expanding providers or building another general browser installer.

chvm helps frontend developers reproduce compatibility and performance issues in old browsers. Show clearly what can be downloaded, what has actually launched, and how to reproduce a result.

## Reliability first

- Use the bundled CLI, isolated CHVM_HOME directories, and offline fixtures in tests. Replace install, open, and uninstall placeholders with lifecycle and failure cases. Cover interrupted downloads, errors, and cache retention.
- Run builds, type checks, and deterministic tests on Linux, macOS, and Windows. Separately run real-browser smoke tests: install, launch with a disposable profile, load a loopback fixture, and record browser version and architecture.
- Run representative old, intermediate, and current builds routinely; sweep the available matrix in bounded batches. Publish a support table distinguishing verified, available, unavailable, and unsupported. Keep legacy browsers isolated: no everyday profiles, personal accounts, or untrusted sites.

## Type safety and maintainability

Keep strict TypeScript and the single bundled npm CLI for now. A rewrite in Go or Rust would change distribution and require rebuilding the test suite before it fixes the current data-handling bugs. Revisit only with measured startup, distribution, or maintenance benefits. Validate HTTP, archive, and disk inputs; separate discovery, resolution, installation, launch, and storage. Model browser, source, OS, and architecture explicitly. Keep existing commands stable and document cache migrations. Apply the existing Prettier conventions incrementally, and add TypeScript-aware lint rules for floating promises and unsafe values.

## Releases

Gate releases on deterministic checks and an installed tarball smoke test. Keep Conventional Commits, semantic-release, CHANGELOG.md, GitHub Releases, and npm in sync. Review whether CI, docs, and test-only commits should trigger package releases. Pin the toolchain, serialize publishing, and verify npm trusted publishing before changing credentials.

## Artifact and browser expansion

1. Add Google Chrome for Testing as a distinct source where it publishes builds. Retain Chromium snapshots for pre-CfT coverage; never substitute one browser silently. Do not promise artifacts upstream never published or cannot run on a modern OS.
2. Add Firefox from Mozilla's archive and verify each supported OS and architecture.
3. Explore discovering and launching system Safari and Safari Technology Preview on macOS. Do not promise installing arbitrary historical Safari or running Safari on Linux/Windows. A Playwright WebKit provider would be labeled WebKit, not Safari.

## Adoption

Follow the [adoption roadmap](adoption-roadmap.md) for work order, activation and repeat-use targets, and stop rules. Prioritize reproducible install and test success over raw stars. Keep product experiments grounded in public or opt-in, sanitized evidence.

## Prioritized execution

These four reviewed designs share an artifact identity and separate upstream availability from a verified launch. They are complementary, not four parallel rewrites.

| Priority | Deliverable | Exit criterion |
| --- | --- | --- |
| P0 · Release confidence | [Testing roadmap](testing-roadmap.md): add packed npm CLI smoke tests to existing three-OS CI; restore the remaining offline suite; then gate releases on an exact, versioned, tested tarball. | A bad package cannot publish; the tested and published digests match. Existing users keep working. |
| P0 · Safer core | [Core architecture](core-architecture-roadmap.md): keep TypeScript; add typed IO, state ownership, staging and literal process arguments before changing providers. | Interrupted installs preserve valid state; CLI and JSON compatibility are covered. |
| P0 · CI proxy support | [#20](https://github.com/amirkabiri/chvm/issues/20): respect standard proxy environment for chvm-owned catalog and download requests. | Proxy selection, bypass, redirects and failure are verified with local fixtures; credentials never appear in diagnostics. |
| P1 · Real Chrome coverage | [Chrome coverage](chrome-coverage-roadmap.md): prove an old and a current full-browser launch per advertised host tuple; ship Chrome for Testing as opt-in and add confirmed older Chromium separately. | Public data clearly shows exact builds, approximate snapshots and unsupported or untested combinations. |
| P1 · Test-runner integration | [#19](https://github.com/amirkabiri/chvm/issues/19): expose a stable installed executable path and prove one pinned Chrome for Testing pairing each with Playwright and Cypress. | Both runners drive a local fixture with the exact chvm-installed build; report runner compatibility separately from installability. |
| P1 · Repro workflow | Prototype downloadable, reviewable repro files and a starter compatibility/performance example against loopback. | A second developer or CI machine can reproduce the same fixture with the same exact browser build without copying any profile. |
| P2 · Other browsers | [Multi-browser roadmap](multi-browser-roadmap.md): Firefox managed installs, then read-only Edge and Safari discovery, then optional Playwright WebKit. | Each provider has official provenance, clear ownership, safe launch, and verified native coverage. |
| P3 · Breadth and distribution | Rotate historical build coverage, work down evidence-backed user demand, and revisit standalone Go only if measured requirements justify it. | Expansion improves verified use cases rather than adding untested catalog rows or another binary to maintain. |

### What would make developers choose chvm

- **Make a browser bug portable.** Prototype `chvm repro` as a small, shareable data file: exact provider artifact identity, expected result and a local fixture reference. It must not store credentials, profiles, private URLs, shell commands, or proprietary fixture content automatically. A teammate can inspect it, fetch the official artifact and reproduce the behavior with a clean profile.
- **Find the regression window.** Once the native smoke path is stable, try a `chvm bisect` for a user-provided local, deterministic compatibility check. Report the last observed passing and first observed failing build, with missing and inconclusive builds explicit. Allow a linear scan when the result is not monotonic; never claim that an untested gap pinpoints a regression.
- **Earn trust with evidence.** Turn the native results into a public machine-generated compatibility matrix linked to CI logs and a ten-minute reproduction walkthrough. Start with one useful example (a CSS, JS, or performance regression on an old and a current browser), then make it copyable as a reusable CI recipe.
- **Measure use, not just stars.** Track aggregate npm downloads, external issues arriving with reproducible fixtures, first-run success in our own smoke tests, and repeat contributor adoption. Avoid default telemetry, artificial stars, and unsolicited outreach. Use these signals to decide which three gaps to tackle next.

## Contributor pull-request intake

Static review against main; these are proposed follow-ups, not claims that contributor heads pass CI or are ready to merge. Keep original authorship or explicit credit when adapting the changes.

| Priority | Contribution | Roadmap decision and acceptance |
| --- | --- | --- |
| P0 | [#2 branch-position resolution](https://github.com/amirkabiri/chvm/pull/2) + [#9 in-process auto-install](https://github.com/amirkabiri/chvm/pull/9) | Fix together. Main's auto-install passes a revision the resolver doesn't recognize; validate a real revision match without confusing major or partial selectors, then call shared install logic and report its typed failure. Test missing and already-installed versions, no duplicate install, and paths with spaces. These changes don't by themselves replace all launch shell calls. |
| P0 | [#5 honor update --force](https://github.com/amirkabiri/chvm/pull/5) | Adapt just cache freshness and explicit refresh to the newer validated, atomic update path. Never let a malformed fresh cache prevent recovery or overwrite a good cache on refresh failure. Verify normal, forced, stale and corrupted cases offline; coordinate fetch semantics with [proxy support #20](https://github.com/amirkabiri/chvm/issues/20). |
| P1 | [#8 full versions and revisions in ls](https://github.com/amirkabiri/chvm/pull/8) | Good small change after a regression test. Keep legacy JSON stable, update human output tests and distinguish catalog branch position from any actual installed revision. Pairs well with [test-runner integration #19](https://github.com/amirkabiri/chvm/issues/19), but a listing change is not an executable-path API. |
| P1 | [#10 Linux, Intel Mac and Windows ARM](https://github.com/amirkabiri/chvm/pull/10) | Split by platform. Start with Linux x64, then Intel Mac and Windows ARM64 as each receives native install-and-render evidence. Do not advertise runtime support from archive names or file existence. ARM32 and ARM64 need separate artifact sources and tests; keep the unverified Linux ARM mapping out. |
| P1 after shared transport and install integrity | [#6 archive cache and --no-cache](https://github.com/amirkabiri/chvm/pull/6) | Useful for CI, but don't persist a download before verification or erase a good cache before a failed refresh. Use provider/version/target identity, atomic writes and a bounded cache; test cache hits and explicit bypass. |
| P1/P2 after launch ownership | [#7 uninstall --force](https://github.com/amirkabiri/chvm/pull/7) | Address busy installs, but don't ship the current command-line substring match and PID-only termination. Verify ownership of the exact launch instance; if ownership cannot be established, fail safely without removing a running install. Test unrelated processes and state preservation. |

## Sources

- [Chrome for Testing](https://developer.chrome.com/docs/automation-and-testing)
- [Mozilla Firefox release archive](https://archive.mozilla.org/pub/firefox/releases/)
- [Apple Safari Technology Preview](https://developer.apple.com/safari/technology-preview/)
- [Semantic-release with GitHub Actions](https://semantic-release.gitbook.io/semantic-release/recipes/ci-configurations/github-actions)
- [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)
