# chvm engineering roadmap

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

Publish an old-browser performance debugging example, a support matrix backed by real tests, a contribution guide, and useful release notes. Measure legitimate npm downloads and GitHub interest; prioritize onboarding and install success over raw stars.

## Sources

- [Chrome for Testing](https://developer.chrome.com/docs/automation-and-testing)
- [Mozilla Firefox release archive](https://archive.mozilla.org/pub/firefox/releases/)
- [Apple Safari Technology Preview](https://developer.apple.com/safari/technology-preview/)
- [Semantic-release with GitHub Actions](https://semantic-release.gitbook.io/semantic-release/recipes/ci-configurations/github-actions)
- [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)
