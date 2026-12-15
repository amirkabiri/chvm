# Test a CSS fallback on two Chromium versions

Does your CSS fallback work in an older browser? This example compares `color-mix()` in Chromium 108 and 138. LG webOS and Samsung Tizen list Chromium 108 for their 2024 web-app engines. A desktop snapshot is useful for checking CSS, but it isn't a TV emulator.

[LG webOS engine versions](https://webostv.developer.lge.com/develop/specifications/web-api-and-web-engine#web-engine) · [Samsung Tizen engine versions](https://developer.samsung.com/smarttv/develop/specifications/web-engine-specifications.html#web-engine-version) · [Chrome color-mix() reference](https://developer.chrome.com/docs/css-ui/css-color-mix)

## Run the comparison

Use a disposable Apple Silicon Mac or Windows x64 test machine. On Apple Silicon, use native Node: `node -p process.arch` should print `arm64`. On macOS, plan one clean desktop test session per browser build. Use a fresh runner or disposable macOS guest for each build; a new terminal alone is not a fresh session. In each session, create a fresh chvm home and select one revision.

**Bash or zsh**

```bash
export CHVM_HOME="$(mktemp -d)"
BROWSER_REVISION=1048383
npx --yes chvm@1.16.1 update
npx --yes chvm@1.16.1 install "$BROWSER_REVISION"
npx --yes chvm@1.16.1 which "$BROWSER_REVISION"
```

**PowerShell**

```powershell
$env:CHVM_HOME = (New-Item -ItemType Directory -Path (Join-Path ([System.IO.Path]::GetTempPath()) ("chvm-css-" + [guid]::NewGuid()))).FullName
$BROWSER_REVISION = '1048383'
npx --yes chvm@1.16.1 update
npx --yes chvm@1.16.1 install $BROWSER_REVISION
npx --yes chvm@1.16.1 which $BROWSER_REVISION
```

After installing, right-click the [example page](https://raw.githubusercontent.com/amirkabiri/chvm/v1.16.1/examples/color-mix-fallback/index.html), choose **Save Link As**, and save it as `index.html` in a new empty folder. No repository checkout is needed. Disconnect the test machine from external networks. In a second terminal, `cd` into that folder and run `python3 -m http.server 8765 --bind 127.0.0.1` (use `py -3` on Windows if needed).

In the first terminal, start the installed browser with `npx --offline --yes chvm@1.16.1 open "$BROWSER_REVISION"`. Go only to `http://127.0.0.1:8765/` and record the swatches. Quit Chromium before reconnecting. Stop the server with Ctrl+C. Repeat the steps with `BROWSER_REVISION` set to `1465706` instead. On macOS, do this in the second clean session; on Windows, a new terminal and fresh chvm home are enough for this recipe.

| Snapshot revision | Browser reports | Expected |
| --- | --- | --- |
| `1048383` | Chromium `108.0.5306.0` | Modern-only swatch is transparent. The fallback matches the literal control. |
| `1465706` | Chromium `138.0.7204.0` | Modern-only and fallback match each other, not the literal control. |

After reconnecting, you can [share a first result, repeat, or blocker](https://github.com/amirkabiri/chvm/issues/new?template=browser-compatibility.yml). Include only the OS, Chromium revision, and what the swatches showed or which step failed. Don’t include private paths, URLs, or logs.

[Windows x64 CI with chvm 1.16.1](https://github.com/amirkabiri/chvm/actions/runs/49447399138/job/152212006519) verified that Chromium 108 and 138 opened visible windows and rendered the local CSS fixture. Chromium 108 needed the fallback; Chromium 138 supported `color-mix()`. The check blocked browser internet access and called the installed CLI directly, not the `npx` wrapper.

[Apple Silicon CI with chvm 1.16.1](https://github.com/amirkabiri/chvm/actions/runs/48952681702) verified both installs and lookups plus Chromium 138 headless rendering. It did not run the two-browser GUI comparison. [Earlier macOS GUI checks used chvm 1.10.9](https://github.com/amirkabiri/chvm/actions/runs/47642997342) in separate sessions. In a [separate Mac CI experiment](https://github.com/amirkabiri/chvm/actions/runs/47661338728/job/146119327231), the second window did not appear in the same desktop session, even with separate chvm homes. That result is specific to CI. Test on the actual TV before shipping.
