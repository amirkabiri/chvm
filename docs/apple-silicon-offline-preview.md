# Apple Silicon offline Chromium preview

This is for compatibility testing, not everyday browsing. The preview lists one exact snapshot for each milestone from M50 through M159, corresponding to the Stable milestone at the time of this preview. These are **Chromium snapshots**, not exact Google Chrome Stable releases. M50–M91 need Rosetta; M92–M159 are native ARM64 builds. Finding or staging a build does not mean it can start on a particular macOS release.

## 1. Download an exact ZIP on the host

Use the preview `chvm` binary. No browser starts in this step.

```sh
chvm research mac-builds
mkdir -m 700 "$HOME/chvm-offline-inputs"
chvm research fetch-mac M50 --directory "$HOME/chvm-offline-inputs"
```

The command prints the path to the verified ZIP. Repeat with another milestone shown by `mac-builds`.

## 2. Move the ZIP and preview CLI into a disposable guest

Prepare native Apple Silicon Node.js and a trusted Python 3.11+ executable in the guest. For M50–M91, have Rosetta available there. Transfer the ZIP and preview package before removing the guest's network adapter. Don't share a regular browsing profile, accounts, or host folders with the test session.

## 3. Stage or dispatch in the disconnected guest

Use absolute paths in the guest for the ZIP and Python. To extract and verify without launching, use `stage-mac` instead of `open-mac`.

```sh
chvm research open-mac M50 --offline-guest \
  --archive /absolute/guest/path/to/the-zip \
  --python /absolute/guest/path/to/python3
```

chvm requests a new browser instance with a fresh profile at `about:blank`. Confirm yourself that a window opens and the exact browser version matches `mac-builds`. If Rosetta, Gatekeeper, or the browser refuses to start, report the milestone, macOS version and whether staging succeeded. Do not bypass system or browser protections. Delete or reset the disposable guest when finished.

