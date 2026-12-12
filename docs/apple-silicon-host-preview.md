# Apple Silicon Chromium beta

On an Apple Silicon Mac with native ARM64 Node:

```sh
chvm ls
chvm install 50
chvm open 50
```

The beta adds the reviewed Chromium milestones starting at 50 to the ordinary commands without requiring a VM. Missing milestones are listed as Preview; existing catalog entries stay intact. In this beta, `latest` and `oldest` include those Preview entries. These are Chromium snapshots, not exact branded Google Chrome releases. Installing a Preview entry uses the generation-pinned archive and verifies the complete ZIP and bundle. New Preview installs require Python 3.11+; if it is not in a standard location, set `CHVM_PREVIEW_PYTHON` to the absolute path of a trusted interpreter. Intel snapshots from 50–91 require Rosetta for launch.

Preview launches use a new profile and open a blank page. Do not use historical Chromium for everyday browsing, sign in, or open untrusted sites. System launch protections are unchanged. A successful install or launch request does not prove the browser window opened. The separate offline research commands remain available for isolated testing.
