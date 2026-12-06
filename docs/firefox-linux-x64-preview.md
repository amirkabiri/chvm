# Mozilla Firefox Linux x64 preview

chvm manages two exact Mozilla Firefox ESR builds (en-US), verified on Ubuntu 22.04 x64:

| Exact selector | Mozilla build ID | Managed render |
| --- | --- | --- |
| `140.0esr` (historical) | `20250617121454` | [Ubuntu 22.04 x64](https://github.com/amirkabiri/chvm/actions/runs/47709119407/job/146270416729) |
| `153.8.0esr` | `20261117185949` | [Ubuntu 22.04 x64](https://github.com/amirkabiri/chvm/actions/runs/47709119407/job/146270416796) |

Use these pinned builds only on trusted test content, in an isolated environment with a disposable profile. The smoke tests ran Firefox as a non-root user in a loopback-only network namespace and verified a local render with content-process sandboxing active. chvm does not manage or disable Firefox's own updater.

Requirements: Linux x86-64, Node.js 20 or newer, a non-root user, GNU tar at `/usr/bin/tar`, `xz`, and Firefox's normal runtime libraries (e.g. GTK 3 on Ubuntu). Use a user-owned `CHVM_HOME` that is not group- or world-writable. The installer verifies the exact Mozilla archive's pinned size and SHA-256 before placing it under `CHVM_HOME/providers/firefox-mozilla/linux64/<selector>`. Both builds can coexist there.

With a chvm build that includes the `153.8.0esr` pin:

```sh
chvm install 153.8.0esr --provider firefox-mozilla
chvm which 153.8.0esr --provider firefox-mozilla
chvm which 153.8.0esr --provider firefox-mozilla --json
```

`which` returns the absolute executable path, or schema-versioned JSON with Mozilla's build ID, without starting Firefox. There is no managed `open`, `uninstall`, moving alias, or `--no-cache`. These tests do not establish compatibility with Cypress or Playwright. For disposable tests, use a fresh `CHVM_HOME` so cleanup is confined to that directory.

See Mozilla's [140.0esr archive and checksum](https://archive.mozilla.org/pub/firefox/releases/140.0esr/), [153.8.0esr archive and checksum](https://archive.mozilla.org/pub/firefox/releases/153.8.0esr/), and the [multi-browser roadmap](multi-browser-roadmap.md).
