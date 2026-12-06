# Test a CSS fallback on two Chromium versions

Does your CSS fallback work in an older browser? This example compares `color-mix()` in Chromium 108 and 138. LG webOS and Samsung Tizen list Chromium 108 for their 2024 web-app engines. A desktop snapshot is useful for checking CSS, but it isn't a TV emulator.

[LG webOS engine versions](https://webostv.developer.lge.com/develop/specifications/web-api-and-web-engine#web-engine) · [Samsung Tizen engine versions](https://developer.samsung.com/smarttv/develop/specifications/web-engine-specifications.html#web-engine-version) · [Chrome color-mix() reference](https://developer.chrome.com/docs/css-ui/css-color-mix)

## Run the comparison

Use a disposable Apple Silicon Mac or Windows x64 test machine. On Apple Silicon, use native Node: `node -p process.arch` should print `arm64`. In a new terminal, create a fresh chvm home and select one revision.

**Bash or zsh**

```bash
export CHVM_HOME="$(mktemp -d)"
BROWSER_REVISION=1048383
npx --yes chvm@1.10.9 update
npx --yes chvm@1.10.9 install "$BROWSER_REVISION"
npx --yes chvm@1.10.9 which "$BROWSER_REVISION"
```

**PowerShell**

```powershell
$env:CHVM_HOME = (New-Item -ItemType Directory -Path (Join-Path ([System.IO.Path]::GetTempPath()) ("chvm-css-" + [guid]::NewGuid()))).FullName
$BROWSER_REVISION = '1048383'
npx --yes chvm@1.10.9 update
npx --yes chvm@1.10.9 install $BROWSER_REVISION
npx --yes chvm@1.10.9 which $BROWSER_REVISION
```

After installing, disconnect the test machine from external networks. In a second terminal at the repository root, serve [the example page](../examples/color-mix-fallback/index.html) on loopback with `python3 -m http.server 8765 --bind 127.0.0.1 --directory examples/color-mix-fallback` (use `py -3` on Windows if needed).

In the first terminal, start the installed browser with `npx --offline --yes chvm@1.10.9 open "$BROWSER_REVISION"`. Go only to `http://127.0.0.1:8765/` and record the swatches. Quit Chromium before reconnecting. Repeat in a new terminal and fresh chvm home with `BROWSER_REVISION` set to `1465706` instead. On macOS, test one build at a time rather than opening both together. Stop the server with Ctrl+C when finished.

| Snapshot revision | Browser reports | Expected |
| --- | --- | --- |
| `1048383` | Chromium `108.0.5306.0` | Modern-only swatch is transparent. The fallback matches the literal control. |
| `1465706` | Chromium `138.0.7204.0` | Modern-only and fallback match each other, not the literal control. |

[Native CI](https://github.com/amirkabiri/chvm/actions/runs/47642997342) verified the published package's update, install, and lookup commands, then exercised its `open` entry point with a local test harness and checked visible windows and rendered colors. The macOS runs used separate runners and homes; the Windows runs opened both revisions sequentially from one home. Test on the actual TV before shipping.
