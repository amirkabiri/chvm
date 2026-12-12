# Apple Silicon Chromium compatibility preview

On an Apple Silicon Mac with native ARM64 Node, run `chvm eap` and highlight **Historical Chromium on Apple Silicon**, press Space to toggle it, then Enter to save. The choice is saved for your current chvm home. Then use the normal commands:

```sh
chvm ls
chvm install 50
chvm open 50
```

Run `chvm eap` again to turn it off. For a one-command override, use `CHVM_APPLE_SILICON_PREVIEW=1 chvm ls`; `0` turns it off for that invocation. Unset any existing override before changing the saved choice.

The preview adds the reviewed Chromium milestones starting at 50 to the ordinary commands without requiring a VM. The readable `chvm ls` table lists the newest version first regardless of channel. The Apple Silicon preview labels those rows `Stable (snapshot)`. If every row says Preview, run `chvm update` to load the ordinary catalog, then run `chvm ls` again. Listing does not change what `chvm install` or `chvm open` selects. The JSON catalog is unchanged, and `latest` and `oldest` still follow milestone order. Missing milestones are listed as Preview, meaning reviewed Chromium snapshots without an ordinary catalog row. The Stable label describes the catalog, not a branded Chrome release or proof of runtime compatibility. Canary is a less-tested Chrome channel; Preview is a chvm label, not a Chrome channel. Google's [versioned Chrome for Testing browser downloads](https://github.com/GoogleChromeLabs/chrome-for-testing#supported-binaries) start at M113; they cannot replace the M50 or M80 snapshots with official Chrome Stable artifacts. Installing a Preview entry uses the generation-pinned archive and verifies the complete ZIP and bundle. New Preview installs require Python 3.11+; if it is not in a standard location, set `CHVM_PREVIEW_PYTHON` to the absolute path of a trusted interpreter. Intel snapshots from 50–91 require Rosetta for launch.

Preview launches use a new profile and open a blank page. Do not use historical Chromium for everyday browsing, sign in, or open untrusted sites. System launch protections are unchanged. A successful install or launch request does not prove the browser window opened. The separate offline research commands remain available for isolated testing.

On one physical M1, Chromium 50 opened a blank window without a toolbar and Chromium 80 crashed at startup. Catalog and installation checks are not evidence of a usable launch. These versions are not marked as working.
