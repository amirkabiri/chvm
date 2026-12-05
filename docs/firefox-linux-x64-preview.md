# Mozilla Firefox Linux x64 preview

This preview manages **one old, exact build**: official Mozilla Firefox ESR `140.0esr`, `en-US`, Linux x64. Use it only on trusted test content, in an isolated environment with a disposable browser profile. This is not current Firefox. chvm does not manage or disable Firefox's own updater; the verified launch used a loopback-only network namespace.

Requirements: Linux x86-64, Node.js 20 or newer, a **non-root** user, GNU tar at `/usr/bin/tar`, `xz`, and Firefox's normal runtime libraries (e.g. GTK 3 on Ubuntu). Use a user-owned `CHVM_HOME` that is not group- or world-writable. The installer downloads the exact Mozilla archive, verifies its pinned size and SHA-256, and installs it under `CHVM_HOME/providers/firefox-mozilla/linux64/140.0esr`.

With a chvm build that includes this preview:

```sh
chvm install 140.0esr --provider firefox-mozilla
chvm which 140.0esr --provider firefox-mozilla
chvm which 140.0esr --provider firefox-mozilla --json
```

`which` returns the absolute path, or schema-versioned JSON with Mozilla's build ID. It does not start Firefox. No managed `open` or `uninstall`, moving aliases, other versions, other systems, or `--no-cache` are supported; legacy Chromium and Chrome for Testing commands are unchanged. For disposable tests, use a fresh `CHVM_HOME` so cleanup is confined to that directory.

See the [official Mozilla archive and published checksum](https://archive.mozilla.org/pub/firefox/releases/140.0esr/) and the [multi-browser roadmap](multi-browser-roadmap.md).
