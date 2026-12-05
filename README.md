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

## License

MIT

---

Made with ❤️ for developers
