# Apple Silicon Chromium compatibility preview

On an Apple Silicon Mac with native ARM64 Node, run `chvm eap` and highlight **Historical Chromium on Apple Silicon**, press Space to toggle it, then Enter to save. The choice is saved for your current chvm home. Use the normal commands to list and install a reviewed build:

```sh
chvm ls
chvm install 50
```

Installing Chromium 50 does not mean it opens: it showed a blank window on the tested M1. For a local launch comparison, Chromium 70 opened on that Mac. Use a fresh profile with trusted local test content only:

```sh
chvm install 70
chvm open 70
```

Run `chvm eap` again to turn it off. For a one-command override, use `CHVM_APPLE_SILICON_PREVIEW=1 chvm ls`; `0` turns it off for that invocation. Unset any existing override before changing the saved choice.

The preview makes reviewed Chromium builds from milestone 50 onward available through the normal commands, without a VM. The table sorts by version, newest first, not by channel. If you only see Preview rows, run `chvm update` to load the ordinary catalog, then run `chvm ls` again.

- **Stable (snapshot)** means the ordinary catalog marks that row Stable. chvm installs a Chromium snapshot at the listed revision, not the official Google Chrome Stable application.
- **Preview** means a reviewed Chromium snapshot fills a milestone missing from the ordinary catalog. It is not a Chrome release channel. Canary is a separate upstream channel, not a more stable form of Preview.

The table labels don't change what `chvm install` or `chvm open` selects. The JSON format is unchanged, and `latest` and `oldest` still follow milestone order. Google's [versioned Chrome for Testing browser downloads](https://github.com/GoogleChromeLabs/chrome-for-testing#supported-binaries) start at M113; they cannot replace the M50 or M80 snapshots with official Chrome Stable artifacts.

Installing a Preview entry uses the generation-pinned archive and verifies the complete ZIP and bundle. New Preview installs require Python 3.11+; if it is not in a standard location, set `CHVM_PREVIEW_PYTHON` to the absolute path of a trusted interpreter. Intel snapshots from 50–91 require Rosetta for launch.

Preview launches use a new profile and open a blank page. Do not use historical Chromium for everyday browsing, sign in, or open untrusted sites. System launch protections are unchanged. A successful install or launch request does not prove the browser window opened. The separate offline research commands remain available for isolated testing.

On one physical M1, Chromium 50 opened a blank window without a toolbar and Chromium 80 closed at startup before its toolbar appeared. Catalog and installation checks are not evidence of a usable launch. These versions are not marked as working.

## Exact Chromium 80 alternate

With Historical Chromium explicitly enabled in `chvm eap`, use `chvm install 80.0.3971.0` to install the reviewed Intel snapshot (revision `716094`). The archive and bundle inventory were checked, but this alternate has not been shown to fix the Apple Silicon launch failure. It does not replace `chvm install 80`, and the available catalog keeps its usual milestone entries.

For a trusted offline test only, use `chvm open 80.0.3971.0`. Use the same full version for `chvm which` and `chvm uninstall`; the exact uninstall remains available with Early Access disabled.

## If a preview closes or stays blank

`chvm open` asks macOS to launch Chromium. In chvm 1.20.1 and later, the historical preview reports whether macOS accepted the request or did not confirm it within 10 seconds. It can still open after a timeout. Neither response verifies that the browser drew a window or stayed open. chvm does not collect macOS crash reports or process samples.

- **Closes immediately:** In [Console](https://support.apple.com/en-mo/guide/console/cnsl664be99a/mac), open **Crash Reports** and look for an existing `.ips` report from that attempt. Match the time and process name. `Chromium` is the browser; `Chromium Helper (GPU)` and other helpers are separate processes.
- **Blank or stuck window:** If it's still running, select the main `Chromium` process, not a helper, in [Activity Monitor](https://support.apple.com/guide/activity-monitor/run-system-diagnostics-actmntr2225/mac). Open the **More** menu and choose **Sample Process**.

If you report the problem, include the Chromium version and revision (if known), macOS version, and whether it closed or stayed blank. Share only a short summary you've reviewed. Don't post full reports or logs, usernames, file paths, or URLs. No need to repeat the launch or turn on error reporting.
