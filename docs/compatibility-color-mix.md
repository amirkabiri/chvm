# Test a CSS fallback on two Chromium versions

Does your CSS fallback work in an older browser? This example compares `color-mix()` in Chromium 108 and 138. LG webOS and Samsung Tizen list Chromium 108 for their 2024 web-app engines. A desktop snapshot is useful for checking CSS, but it isn't a TV emulator.

[LG webOS engine versions](https://webostv.developer.lge.com/develop/specifications/web-api-and-web-engine#web-engine) · [Samsung Tizen engine versions](https://developer.samsung.com/smarttv/develop/specifications/web-engine-specifications.html#web-engine-version) · [Chrome color-mix() reference](https://developer.chrome.com/docs/css-ui/css-color-mix)

## Run the comparison

Use a disposable Apple Silicon Mac or Windows x64 test machine. On Apple Silicon, use native Node: `node -p process.arch` should print `arm64`. On macOS, plan one clean desktop test session per browser build. Use a fresh runner or disposable macOS guest for each build; a new terminal alone is not a fresh session. In each session, create a fresh chvm home and select one revision.

**Bash or zsh**

```bash
css_home=
css_revision=
BROWSER_REVISION=1048383
new_home="$(mktemp -d)" && test -n "$new_home" &&
  CHVM_HOME="$new_home" npx --yes chvm@1.16.1 update &&
  CHVM_HOME="$new_home" npx --yes chvm@1.16.1 install "$BROWSER_REVISION" &&
  CHVM_HOME="$new_home" npx --yes chvm@1.16.1 which "$BROWSER_REVISION" &&
  css_home="$new_home" css_revision="$BROWSER_REVISION"
```

**PowerShell**

```powershell
$cssHome = $null
$cssRevision = $null
$BROWSER_REVISION = '1048383'
$previousHome = $env:CHVM_HOME
try {
    $npxCommand = (Get-Command npx.cmd -CommandType Application -TotalCount 1 -ErrorAction Stop).Source
    $env:CHVM_HOME = (New-Item -ItemType Directory -ErrorAction Stop -Path (
        Join-Path ([System.IO.Path]::GetTempPath()) ("chvm-css-" + [guid]::NewGuid())
    )).FullName
    if ([string]::IsNullOrWhiteSpace($env:CHVM_HOME)) { throw 'No temporary home was created.' }

    & $npxCommand --yes chvm@1.16.1 update
    if ($LASTEXITCODE -ne 0) { throw 'chvm update failed.' }
    & $npxCommand --yes chvm@1.16.1 install $BROWSER_REVISION
    if ($LASTEXITCODE -ne 0) { throw 'chvm install failed.' }
    & $npxCommand --yes chvm@1.16.1 which $BROWSER_REVISION
    if ($LASTEXITCODE -ne 0) { throw 'chvm which failed.' }

    $cssHome = $env:CHVM_HOME
    $cssRevision = $BROWSER_REVISION
} finally {
    $env:CHVM_HOME = $previousHome
}
```

After setup succeeds, right-click the [example page](https://raw.githubusercontent.com/amirkabiri/chvm/v1.16.1/examples/color-mix-fallback/index.html), choose **Save Link As**, and save it as `index.html` in a new empty folder. No repository checkout is needed. Disconnect the test machine from external networks. In a second terminal, `cd` into that folder and run `python3 -m http.server 8765 --bind 127.0.0.1` (use `py -3` on Windows if needed).

Back in the first terminal, run the matching launch block. If setup failed or you changed revisions, run setup again before disconnecting.

**Bash or zsh**

```bash
if [ -n "${css_home:-}" ] && [ -d "$css_home" ] &&
   [ -n "${css_revision:-}" ] && [ "$css_revision" = "${BROWSER_REVISION:-}" ]; then
  CHVM_HOME="$css_home" npx --offline --yes chvm@1.16.1 open "$css_revision"
else
  printf '%s\n' 'Run the setup for this revision in this terminal first.' >&2
fi
```

**PowerShell**

```powershell
if (-not $cssHome -or -not $cssRevision -or $cssRevision -ne $BROWSER_REVISION -or
    -not (Test-Path -LiteralPath $cssHome -PathType Container)) {
    throw 'Run the setup for this revision in this terminal first.'
}
$previousHome = $env:CHVM_HOME
try {
    $npxCommand = (Get-Command npx.cmd -CommandType Application -TotalCount 1 -ErrorAction Stop).Source
    $env:CHVM_HOME = $cssHome
    & $npxCommand --offline --yes chvm@1.16.1 open $cssRevision
    if ($LASTEXITCODE -ne 0) { throw 'chvm open failed.' }
} finally {
    $env:CHVM_HOME = $previousHome
}
```

Go only to `http://127.0.0.1:8765/` and record the swatches. Quit Chromium before reconnecting. Stop the server with Ctrl+C. Repeat with `BROWSER_REVISION` set to `1465706` in the setup block. On macOS, use the second clean session; on Windows, a new terminal and fresh chvm home are enough for this recipe.

| Snapshot revision | Browser reports | Expected |
| --- | --- | --- |
| `1048383` | Chromium `108.0.5306.0` | Modern-only swatch is transparent. The fallback matches the literal control. |
| `1465706` | Chromium `138.0.7204.0` | Modern-only and fallback match each other, not the literal control. |

After reconnecting, you can [share a first result, repeat, or blocker](https://github.com/amirkabiri/chvm/issues/new?template=browser-compatibility.yml). Include only the OS, Chromium revision, and what the swatches showed or which step failed. Don’t include private paths, URLs, or logs.

[Windows x64 CI with chvm 1.16.1](https://github.com/amirkabiri/chvm/actions/runs/49447399138/job/152212006519) verified that Chromium 108 and 138 opened visible windows and rendered the local CSS fixture. Chromium 108 needed the fallback; Chromium 138 supported `color-mix()`. The check blocked browser internet access and called the installed CLI directly, not the `npx` wrapper.

[Apple Silicon CI with chvm 1.16.1](https://github.com/amirkabiri/chvm/actions/runs/48952681702) verified both installs and lookups plus Chromium 138 headless rendering. It did not run the two-browser GUI comparison. [Earlier macOS GUI checks used chvm 1.10.9](https://github.com/amirkabiri/chvm/actions/runs/47642997342) in separate sessions. In a [separate Mac CI experiment](https://github.com/amirkabiri/chvm/actions/runs/47661338728/job/146119327231), the second window did not appear in the same desktop session, even with separate chvm homes. That result is specific to CI. Test on the actual TV before shipping.
