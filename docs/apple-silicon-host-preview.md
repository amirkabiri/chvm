# Apple Silicon Chromium compatibility preview

On an Apple Silicon Mac with native ARM64 Node, run `chvm eap` and highlight **Historical Chromium on Apple Silicon**, press Space to toggle it, then Enter to save. The choice is saved for your current chvm home. Then use the normal commands:

```sh
chvm ls
chvm install 50
chvm open 50
```

Run `chvm eap` again to turn it off. For a one-command override, use `CHVM_APPLE_SILICON_PREVIEW=1 chvm ls`; `0` turns it off for that invocation. Unset any existing override before changing the saved choice.

The preview makes reviewed Chromium builds from milestone 50 onward available through the normal commands, without a VM. The table sorts by version, newest first, not by channel. If you only see Preview rows, run `chvm update` to load the ordinary catalog, then run `chvm ls` again.

- **Stable (snapshot)** means the ordinary catalog marks that row Stable. chvm installs a Chromium snapshot at the listed revision, not the official Google Chrome Stable application.
- **Preview** means a reviewed Chromium snapshot fills a milestone missing from the ordinary catalog. It is not a Chrome release channel. Canary is a separate upstream channel, not a more stable form of Preview.

The table labels don't change what `chvm install` or `chvm open` selects. The JSON format is unchanged, and `latest` and `oldest` still follow milestone order. Google's [versioned Chrome for Testing browser downloads](https://github.com/GoogleChromeLabs/chrome-for-testing#supported-binaries) start at M113; they cannot replace the M50 or M80 snapshots with official Chrome Stable artifacts.

Installing a Preview entry uses the generation-pinned archive and verifies the complete ZIP and bundle. New Preview installs require Python 3.11+; if it is not in a standard location, set `CHVM_PREVIEW_PYTHON` to the absolute path of a trusted interpreter. Intel snapshots from 50–91 require Rosetta for launch.

Preview launches use a new profile and open a blank page. Do not use historical Chromium for everyday browsing, sign in, or open untrusted sites. System launch protections are unchanged. A successful install or launch request does not prove the browser window opened. The separate offline research commands remain available for isolated testing.

On one physical M1, Chromium 50 opened a blank window without a toolbar and Chromium 80 crashed at startup. Catalog and installation checks are not evidence of a usable launch. These versions are not marked as working.
