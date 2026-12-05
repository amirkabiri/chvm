# chvm — Chromium Version Manager

Install pinned Chromium snapshots for frontend compatibility testing on Apple Silicon macOS and Windows x64, with Chrome for Testing and Firefox previews on Linux x64.

## Quick start

Requires Node.js 20 or newer. On Apple Silicon macOS and Windows x64, run these commands in your terminal, including PowerShell. No shell alias is needed.

```text
npx --yes chvm@1.5.0 update
npx --yes chvm@1.5.0 install 1465706
npx --yes chvm@1.5.0 which 1465706
```

Revision `1465706` is labeled `138.0.7204.185` in the catalog. The binary reports Chromium `138.0.7204.0`. [Native CI](https://github.com/amirkabiri/chvm/actions/runs/47501069567) installed and rendered a local test page with this revision on both platforms. A [separate native GUI smoke](https://github.com/amirkabiri/chvm/actions/runs/47525217723) verified `chvm open` for this revision on both platforms. Use chvm 1.5.2 or newer for the tested launcher.

For a bare `chvm` command, run `npm install --global chvm`. Use `chvm ls --json` for your platform's catalog. The selector `latest` means the newest entry in that catalog, not the latest public Google Chrome release. A catalog entry alone does not prove the browser will run. Use old snapshots only with isolated profiles and local fixtures.

### Chrome for Testing preview on Linux x64

This installs one exact full Chrome build, independently of the Chromium snapshot catalog:

```text
npx --yes chvm@1.5.0 install 158.0.8127.107 --provider chrome-for-testing
npx --yes chvm@1.5.0 which 158.0.8127.107 --provider chrome-for-testing
```

[Copy the runnable Playwright Test and Cypress example](examples/e2e-pinned-chrome/README.md) to try this with **published chvm 1.7.1** and a pinned browser on Ubuntu 22.04 x64. The example needs no chvm source build.

[Managed runner CI](https://github.com/amirkabiri/chvm/actions/runs/47523751933) verified Playwright and Cypress with the path returned by `chvm which` on Ubuntu x64. See the [pinned runner lab](scripts/managed-cft-lab/README.md) for the tested versions and commands. This preview does not support other builds, platforms, `chvm open`, or `chvm uninstall` for this provider.

### Try a real CSS fallback

[Compare Chromium 108 and 138](docs/compatibility-color-mix.md) on the same local `color-mix()` fixture. Both snapshots were tested on Apple Silicon and Windows x64. This is a desktop-engine baseline, not a Smart TV device test. See the [verified browser coverage table](docs/verified-browser-coverage.md) for the tested versions and platforms.

### Firefox ESR preview on Linux x64

Use a non-root account with GNU tar and xz. This preview manages only Mozilla Firefox ESR `140.0esr` (en-US):

```text
npx --yes chvm@1.7.0 install 140.0esr --provider firefox-mozilla
npx --yes chvm@1.7.0 which 140.0esr --provider firefox-mozilla
```

[Native CI](https://github.com/amirkabiri/chvm/actions/runs/47527565680/job/145697402037) used the executable returned by `which` to render a local page with Firefox's sandbox active. Read the [Firefox preview notes](https://github.com/amirkabiri/chvm/blob/main/docs/firefox-linux-x64-preview.md) before using it. It does not add managed `open`, `uninstall`, browser update control, or other builds and platforms.

### Detect Edge or Safari already installed on this machine

`npx --yes chvm@1.7.0 detect --json` reports supported system browser metadata without installing, starting, or changing the browser. Native CI verified Windows x64 Edge and system Safari on Apple Silicon. Safari Technology Preview detection is experimental.

## Features

- ✅ Install and manage multiple Chromium versions
- ✅ Separate profiles per version
- ✅ Everything stored in `~/.chvm` (no system pollution)
- ✅ CORS disable support for development

## Commands

| Command                                | Description                                                    |
| -------------------------------------- | -------------------------------------------------------------- |
| `chvm update [--force]`                | Refresh available versions; reuse a valid local cache for one hour unless `--force` is set |
| `chvm detect [--json]`                 | Inspect supported system browsers without launching them      |
| `chvm ls [--json]`                     | List available and installed versions                          |
| `chvm install <version>`               | Install a version (version number, revision, or latest/oldest) |
| `chvm which <version> [--json]`        | Print the executable path of an exact installed build |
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
