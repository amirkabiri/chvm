# chvm — Chromium Version Manager

A lightweight CLI tool for managing multiple Chromium versions on macOS (Apple Silicon) and Windows (x64).

## ⚠️ Development Status

**chvm is currently unstable.** We recommend using it via npx to automatically get bug fixes:

```bash
alias chvm="npx -y chvm"
```

Add this alias to your `~/.zshrc` or `~/.bashrc` to make it permanent.

## Requirements

- Node.js >= 20.0.0

## Quick Start

Download your platform’s version list and inspect it:

```bash
chvm update
chvm ls --json
```

Copy a full `version` value from the `available` list and use it in place of `<version>` in `chvm open <version>`. This installs the snapshot if needed. To install without opening, use `chvm install <version>`. To remove it later, use `chvm uninstall <version>` with the exact version you installed.

`latest` selects the newest entry in your current chvm catalog, not the latest public release of Google Chrome. A catalog entry is not a guarantee that its snapshot will launch on your OS. Use old snapshots with isolated test profiles and local fixtures, not for everyday browsing.

### A verified snapshot for local testing

On Apple Silicon macOS and Windows x64, this installs the snapshot tested by [native CI](https://github.com/amirkabiri/chvm/actions/runs/47497169010):

```bash
chvm update
chvm install 1465706
```

The catalog labels revision `1465706` as `138.0.7204.185`; the snapshot binary reports Chromium `138.0.7204.0`. Use the revision to reproduce the exact artifact. CI verified that the packaged CLI installed the snapshot and that the binary rendered a local page with a disposable profile. It did not verify the interactive `chvm open` command.

## Features

- ✅ Install and manage multiple Chromium versions
- ✅ Separate profiles per version
- ✅ Everything stored in `~/.chvm` (no system pollution)
- ✅ CORS disable support for development

## Commands

| Command                                | Description                                                    |
| -------------------------------------- | -------------------------------------------------------------- |
| `chvm update [--force]`                | Refresh available versions; reuse a valid local cache for one hour unless `--force` is set |
| `chvm ls [--json]`                     | List available and installed versions                          |
| `chvm install <version>`               | Install a version (version number, revision, or latest/oldest) |
| `chvm open <version> [--disable-cors]` | Open a version (auto-installs if needed)                       |
| `chvm uninstall <version> [--force]`   | Uninstall a version                                            |

## Proxies in CI

chvm reads `HTTPS_PROXY` for HTTPS requests and `HTTP_PROXY` for HTTP requests, then falls back to `ALL_PROXY`. Set an explicit `http://` or `https://` proxy URL. SOCKS is not supported. Lowercase settings take precedence when both spellings are set and the environment distinguishes them.

`NO_PROXY` (or `no_proxy`) bypasses the proxy for matching hosts. Use a comma-separated list. An exact hostname matches only that name; `.example.com` or `*.example.com` also matches its subdomains. An optional `:port` narrows a match, and `*` bypasses all proxies. chvm applies these rules again after redirects and rejects HTTPS-to-HTTP redirects.

This applies to chvm catalog, metadata, and archive requests, not Chromium’s own traffic or downloads made by Playwright or Cypress. Proxy failures never trigger a direct retry, TLS is still verified, and proxy credentials aren’t printed in errors.

## License

MIT

<details>
<summary>Bundled Undici license notice</summary>

```text
MIT License

Copyright (c) Matteo Collina and Undici contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

</details>

---

Made with ❤️ for developers
