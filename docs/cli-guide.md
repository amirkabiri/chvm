# chvm CLI guide

## Upgrading chvm

Run `chvm upgrade` to update the copy you invoked to the configured registry’s stable `latest` version for `chvm`. It uses the installation's package manager and does not update installed browsers or profiles. Unlike `chvm update`, which refreshes only the browser catalog, `upgrade` updates the CLI itself.

The command recognizes npm, pnpm and Yarn Classic global installs, and eligible local installs with one matching lockfile. Yarn 2+ must use the `node-modules` linker. A local upgrade can update its project's manifest and lockfile using the original manager; the command suppresses lifecycle scripts and keeps ordinary dependency and development-dependency pins in their group. Use your package manager directly for workspaces, Yarn Plug'n'Play, aliases, links, or ambiguous layouts. For a one-off invocation such as `npx chvm`, request `chvm@latest` in your original invocation instead. The command never chooses a different installation to work around an error. If pnpm’s release-age policy blocks the latest version, retry after the release is eligible.

Older pnpm versions can reject global upgrades if their virtual store is reached through a symlinked directory. If pnpm reports a global virtual-store mismatch, resolve it with pnpm before retrying. chvm does not rewrite or relocate the pnpm store.

### Optional release notice

In an interactive terminal, bare `chvm`, `chvm install`, and `chvm update` can check npm’s public `chvm` latest tag in the background, at most once every 10 minutes per chvm home. Each bare `chvm` invocation shows a cached newer version on stderr while your installation is behind and the check is less than 24 hours old. It never upgrades automatically or waits for the registry. The lookup uses the normal proxy and TLS settings and sends no CLI arguments or installed version.

Set `CHVM_DISABLE_UPDATE_CHECK=1` to disable the check and notice. CI, redirected streams, `install --quiet`, help/version, `which`, `detect`, listings, and `upgrade` do not use this background check.

## Install one desktop Chromium snapshot

The package requires Node.js 20 or newer. For a new setup, use a [maintained Node.js LTS release](https://nodejs.org/en/about/previous-releases). The commands work in a terminal on Apple Silicon macOS or Windows x64, including PowerShell.

On Apple Silicon, run `node -p process.arch` in the same terminal. It should print `arm64`. If it prints `x64` or chvm reports `Unsupported platform: darwin x64`, select a native Apple Silicon Node.js build in that terminal and retry. [Native and translated Node were checked separately](https://github.com/amirkabiri/chvm/pull/154).

```text
npx --yes chvm@1.16.1 update
npx --yes chvm@1.16.1 install 1465706
npx --yes chvm@1.16.1 which 1465706
```

Revision `1465706` is labeled `138.0.7204.185` in the catalog. The binary reports Chromium `138.0.7204.0`. [The published quickstart check](https://github.com/amirkabiri/chvm/actions/workflows/published-desktop-quickstart.yml) verifies the pinned npm package, runs these commands on both hosts with Node.js 20.20.2, and renders a loopback page headlessly. A [separate native GUI smoke](https://github.com/amirkabiri/chvm/actions/runs/47525217723) verified `chvm open` for this revision on both platforms. Use chvm 1.5.2 or newer for the tested launcher.

For a bare `chvm` command, run `npm install --global chvm`. Use `chvm ls --json` for your platform's catalog. The selector `latest` means the newest entry in that catalog, not the latest public Google Chrome release. Short version selectors match whole components: `138` and `138.0` can select `138.0.7204.185`, but `13` and `138.0.72` cannot. A catalog entry alone does not prove the browser will run. Use old snapshots only with isolated profiles and local fixtures.

On Apple Silicon, use `chvm eap` to enable the [compatibility preview](apple-silicon-host-preview.md) and install Chromium milestones from 50 onward. Chromium 50 and 80 can be installed, but both have [known launch issues](https://github.com/amirkabiri/chvm/issues/353).

### Try a fresh Chromium install

With chvm 1.10.2 or newer, `install --no-cache` requires a fresh Chromium snapshot install. It refuses to replace an existing install. The Chrome for Testing and Firefox previews do not support this flag.

Run the recipe in a separate terminal. It uses a new temporary `CHVM_HOME` and only installs revision `1465706` if the catalog update succeeds. Your usual chvm home is untouched, and the temporary files are not deleted automatically.

Apple Silicon macOS (POSIX shell):

```sh
(
  CHVM_HOME=$(mktemp -d "${TMPDIR:-/tmp}/chvm-fresh.XXXXXX") &&
  test -n "$CHVM_HOME" &&
  export CHVM_HOME &&
  npx --yes chvm@1.16.1 update &&
  npx --yes chvm@1.16.1 install 1465706 --no-cache
)
```

Windows x64 (PowerShell):

```powershell
& {
  $ErrorActionPreference = 'Stop'
  $previousHome = $env:CHVM_HOME
  try {
    $dir = Join-Path ([IO.Path]::GetTempPath()) ("chvm-fresh-" + [guid]::NewGuid())
    $env:CHVM_HOME = (New-Item -ItemType Directory -Path $dir -ErrorAction Stop).FullName
    if ([string]::IsNullOrWhiteSpace($env:CHVM_HOME)) { throw 'No temporary home was created.' }

    npx.cmd --yes chvm@1.16.1 update
    if ($LASTEXITCODE -ne 0) { throw 'chvm update failed; Chromium was not installed.' }
    npx.cmd --yes chvm@1.16.1 install 1465706 --no-cache
    if ($LASTEXITCODE -ne 0) { throw 'chvm install failed.' }
  } finally {
    $env:CHVM_HOME = $previousHome
  }
}
```

## Chrome for Testing preview on Linux x64

Install either reviewed Chrome for Testing build independently of the Chromium snapshot catalog:

```text
npx --yes chvm@1.8.0 install 156.0.8078.80 --provider chrome-for-testing
npx --yes chvm@1.8.0 install 158.0.8127.107 --provider chrome-for-testing
npx --yes chvm@1.8.0 which 156.0.8078.80 --provider chrome-for-testing
```

[Copy the runnable Playwright Test and Cypress example](https://github.com/amirkabiri/chvm/tree/main/examples/e2e-pinned-chrome) to compare native HTML-in-Canvas with a fallback on Ubuntu 22.04 x64. Both builds render the same pixel through different paths. The [native-drawing requirement](https://github.com/amirkabiri/chvm/tree/main/examples/e2e-pinned-chrome#require-native-html-in-canvas) shows how to turn that difference into a pass/fail result. The example installs its locked chvm release from npm and needs no source build. Each invocation creates a disposable browser home; to keep exact builds for repeat runs, use the [existing-project setup](https://github.com/amirkabiri/chvm/tree/main/examples/e2e-pinned-chrome#use-the-managed-browser-in-your-own-project) instead.

[Managed runner CI](https://github.com/amirkabiri/chvm/actions/runs/47573367436) checks both exact paths from `chvm which` on Ubuntu 22.04 x64. For a non-runner-specific example, the [Jellyfin browser smoke case study](https://github.com/amirkabiri/chvm/blob/main/docs/external-browser-smoke.md) shows how an existing test accepts the executable path without rebuilding chvm. This preview does not support other builds, platforms, `chvm open`, or `chvm uninstall` for this provider.

### Share a two-build reproduction

Run the [tested example](https://amirkabiri.github.io/chvm/#ci-quick-start) in the extracted `chvm-example` folder:

```sh
npm ci --ignore-scripts
npm run e2e:playwright
```

In the example, Chrome `156.0.8078.80` uses a fallback and `158.0.8127.107` draws natively. Both produce the same pixel.

[Share your result or a blocker](https://github.com/amirkabiri/chvm/issues/new?template=browser-compatibility.yml). For the stock example, name it, include the two pins, and give one sentence with the expected and actual result. Choose **Successful repeat** for a later run, not the example's built-in replay. If your own synthetic test behaves differently across builds, put both rows in **Example or minimal reproduction** and use the blocked or different pin in the main version field.

```text
chvm version / provider:
Host OS release / architecture (native or emulated):
Runner / version:
Public fixture or minimal steps:
Requested pin | Browser-reported version | Stage | Expected | Observed
Failing pin   |                          |       |          |
Passing pin   |                          |       |          |
```

If you did not independently observe the running version, write `not observed`. Report only the relevant stage (install, locate, launch, or render) and a short result. Leave out raw logs, executable paths, proxy settings, and private URLs.

## Historical Windows research pilot

The [isolated research guide](historical-snapshot-access.md) covers exact revision `664998` on stock native Windows x64. This one-revision pilot is separate from the normal catalog and does not launch the browser. Use it only for trusted local fixtures.

## Firefox ESR preview on Linux x64

Use a non-root account with GNU tar and xz. Use chvm 1.12.0 or newer for the exact en-US Mozilla ESR build `153.9.0esr`:

```sh
chvm install 153.9.0esr --provider firefox-mozilla
chvm which 153.9.0esr --provider firefox-mozilla
```

[Ubuntu 22.04 x64 CI](https://github.com/amirkabiri/chvm/actions/runs/48079659224/job/147523915956) verified offline reuse and rendered a local page with Firefox's content-process sandbox active. The `140.0esr` and `153.8.0esr` selectors still work. For managed launch, use [chvm 1.17.0](https://github.com/amirkabiri/chvm/releases/tag/v1.17.0) or newer in a non-root graphical Linux x64 session:

```sh
chvm open 153.9.0esr --provider firefox-mozilla
```

Only `153.9.0esr` supports `open`; the packaged launch was verified on Ubuntu 24.04 x64 with X11. Use trusted test content. See the [Firefox launch notes](firefox-linux-x64-preview.md#open-firefox) for profile and runtime details. chvm does not manage Firefox uninstall or updates.

## Detect an installed browser without launching it

`chvm detect` reads installed browser metadata without starting or changing a browser. It checks Edge on Windows x64, and Safari and Firefox on Apple Silicon. The Firefox check only looks at `/Applications/Firefox.app`. It does not search other folders, examine profiles, identify a Firefox update channel, or verify that Firefox launches. Safari Technology Preview detection remains experimental.

`chvm detect --json` keeps the original version 1 report. Use `chvm detect --json --json-version 2` to include Firefox on Apple Silicon. Neither report includes installation paths.

## Commands

| Command                                | Description                                                    |
| -------------------------------------- | -------------------------------------------------------------- |
| `chvm update [--force]`                | Refresh available versions; reuse a valid local cache for one hour unless `--force` is set |
| `chvm detect [--json]`                 | Inspect supported system browsers without launching them      |
| `chvm ls [--json]`                     | List available and installed versions                          |
| `chvm install <version>`               | Install a version (version number, revision, or latest/oldest) |
| `chvm which <version> [--json]`        | Print the executable path of an exact installed build |
| `chvm open <version> [--disable-cors]` | Open a version (auto-installs if needed)                       |
| `chvm uninstall <version> [--force]`   | Remove a managed Chromium snapshot and its chvm profile |
| `chvm feedback`                        | Preview and optionally send feedback to the chvm maintainer |

### Send feedback and choose what to include

Run `chvm feedback` in an interactive terminal. Enter one line about what happened. Leave out secrets, personal details, and private URLs or paths.

- If recent command history is available, chvm shows the exact excerpt. Type `include` to attach it or press Enter to leave it out.
- Check **Text to send**. Type `send` to submit to Sentry for the chvm maintainer, or press Enter to cancel. Nothing is submitted without that confirmation.

Since 1.16.0, chvm can keep up to 16 local command results on verified Linux ext4 or tmpfs paths. The attachment only uses results from the last 24 hours and contains command names, rounded times, and generic outcomes for `update`, `open`, `install`, `uninstall`, and `upgrade`. It does not contain command arguments, browser output, URLs, paths, or environment variables. A successful `open` row only means the CLI handed off the launch. macOS, Windows, and Linux paths that fail the storage checks use text-only feedback.

Automatic error reporting is separate and off by default. Set `CHVM_ERROR_REPORTING=1` to opt in. If an HTTPS proxy is selected for Sentry, chvm does not submit feedback or automatic error reports through it.

### Find an exact Chromium snapshot

`chvm ls` shows the full catalog label and snapshot revision. `* installed` means the recorded revision matches the catalog; if they differ, the table shows the recorded revision separately. Use `chvm which <revision>` to locate an installed executable. If more than one receipt matches, use the exact four-part label.

### `chvm` shows CrewHaus commands

Install the unscoped npm package `chvm` for Chromium Version Manager, not [`@crewhaus/chvm`](https://crewhaus.ai/docs/quickstart/). If you use both tools, install an exact `chvm` version in a separate project and run its local shim (`./node_modules/.bin/chvm` or `.\node_modules\.bin\chvm.cmd` on Windows). Set `CHVM_HOME` to a separate directory first. Both tools can use `~/.chvm` by default; don't delete that directory to fix a command-name mix-up.

### `HTTP request failed` on Node.js 26

If `chvm update` fails and `chvm --version` is older than 1.12.2, update chvm with the same package manager you used to install it. Then retry `chvm update --force`. Version 1.12.2 fixed a Node.js 26 HTTP compatibility problem. If the error persists on a newer release, check the proxy settings below.

### Damaged snapshot catalog

Current catalogs are cached separately for each platform. Older homes can still read a legacy `available.json` offline until the first successful scoped update. A plain `chvm update` fetches the current platform when its scoped catalog is missing. If the catalog is damaged, run `chvm update --force`. It does not reinstall browsers, change profiles, or rewrite the legacy file.

### Chromium snapshot archive errors

Since chvm 1.10.4, a catalog entry can resolve to a revision even when no exact archive exists for your platform. chvm won’t substitute a different archive.

Starting in chvm 1.10.5, an ordinary snapshot download must match its expected size before extraction. chvm checks CRC32C when available and reports when it could check only the length. A mismatch stops the install without recording it. These are transfer checks, not signature verification.

If a download keeps failing, [report the revision, OS and architecture](https://github.com/amirkabiri/chvm/issues/new?template=browser-compatibility.yml), and include the short error message. Leave out proxy settings and private paths.

### Oversized snapshot registry

Ordinary Chromium snapshot commands accept up to 8 MiB of UTF-8 data in the chvm home's `installed.json`. chvm does not truncate or reset it. If a read or a planned registry change exceeds that limit, back up the file and restore or repair a verified registry before retrying. This limit does not apply to the separate Chrome for Testing or Firefox receipts.

### Ambiguous snapshot registry

If Chromium snapshot `which` reports an ambiguous installed registry, it did not choose an executable or change your files. Back up `installed.json` in your chvm home, then check for duplicate record labels or duplicate/miscased `revision` and `path` fields in a record. These fields are case-sensitive. This check does not change other providers or migrate the registry.

### Open a managed Chromium snapshot

`chvm open <version>` rechecks the selected revision and its expected installation directory before opening the browser. It uses a separate chvm profile and refuses a redirected managed install or profile directory.

### Uninstall a managed Chromium snapshot

`chvm uninstall <version>` removes the selected managed browser, its chvm profile, and its temporary files. Back up profile data you want to keep. If a revision matches more than one installation, select its exact four-part catalog version. `--force` is accepted for compatibility and does not bypass managed-path validation.

### Chromium snapshot install or uninstall is busy

If chvm reports `Lock file is already being held`, let the other chvm operation using the same `CHVM_HOME` finish, then retry. `uninstall --force` does not bypass the lock. The `chvm.lock` file can remain after a command exits; that alone does not mean anything is locked. Do not delete lock files to unblock a live operation. Independent CI jobs can use separate `CHVM_HOME` directories instead of sharing installation state. An ordinary `install` schedules up to ten minutes of lock retry delays. That budget does not include filesystem calls, downloading, or extraction.

## Proxies in CI

chvm reads `HTTPS_PROXY` for HTTPS requests and `HTTP_PROXY` for HTTP requests, then falls back to `ALL_PROXY`. Set an explicit `http://` or `https://` proxy URL. SOCKS is not supported. Lowercase settings take precedence when both spellings are set and the environment distinguishes them.

`NO_PROXY` (or `no_proxy`) bypasses the proxy for matching hosts. Use a comma-separated list. An exact hostname matches only that name; `.example.com` or `*.example.com` also matches its subdomains. An optional `:port` narrows a match, and `*` bypasses all proxies. chvm applies these rules again after redirects and rejects HTTPS-to-HTTP redirects.

This applies to chvm catalog, metadata, and archive requests, not Chromium’s own traffic or downloads made by Playwright or Cypress. Proxy failures never trigger a direct retry, TLS is still verified, and proxy credentials aren’t printed in errors.

Ordinary Chromium snapshot installs allow up to 30 minutes for the archive transfer, including redirects and the response body. This limit does not include metadata lookup or extraction.
