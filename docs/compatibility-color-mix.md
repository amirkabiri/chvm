# Test a CSS fallback on two Chromium versions

This example reproduces one browser-engine difference relevant to older TV web apps. LG webOS and Samsung Tizen list Chromium 108 for their 2024 web-app engines. Chrome added `color-mix()` in version 111. A desktop Chromium snapshot can help you check CSS behavior before real device testing; it is not a TV emulator.

- [LG webOS engine versions](https://webostv.developer.lge.com/develop/specifications/web-api-and-web-engine#web-engine)
- [Samsung Tizen engine versions](https://developer.samsung.com/smarttv/develop/specifications/web-engine-specifications.html#web-engine-version)
- [Chrome's color-mix() reference](https://developer.chrome.com/docs/css-ui/css-color-mix)

## Run the comparison

On Apple Silicon macOS or Windows x64, create a fresh chvm home, then install both snapshots. You can use a shell-specific environment variable assignment or set it for the process in your usual way.

**Bash or zsh**

```bash
export CHVM_HOME="$(mktemp -d)"
```

**PowerShell**

```powershell
$env:CHVM_HOME = (New-Item -ItemType Directory -Path (Join-Path ([System.IO.Path]::GetTempPath()) ("chvm-css-" + [guid]::NewGuid()))).FullName
```

In that same shell:

```text
npx --yes chvm@1.5.2 update
npx --yes chvm@1.5.2 install 1048383
npx --yes chvm@1.5.2 install 1465706
npx --yes chvm@1.5.2 which 1048383
npx --yes chvm@1.5.2 which 1465706
```

Serve [the example page](../examples/color-mix-fallback/index.html) on loopback only. From the repository root, run `python3 -m http.server 8765 --bind 127.0.0.1 --directory examples/color-mix-fallback` (use `py -3` on Windows if needed). Leave that server running and, in a terminal with the same temporary `CHVM_HOME`, start both versions:

```text
npx --yes chvm@1.5.2 open 1048383
npx --yes chvm@1.5.2 open 1465706
```

Open `http://127.0.0.1:8765/` in each window and compare the swatches. chvm uses separate profiles for the two versions inside the temporary home. Keep old snapshots away from public sites and personal profiles. Stop the server with Ctrl+C afterward.

| Snapshot revision | Browser reports | Expected |
| --- | --- | --- |
| `1048383` | Chromium `108.0.5306.0` | Modern-only swatch is transparent. The fallback swatch matches the literal control. |
| `1465706` | Chromium `138.0.7204.0` | The modern-only and fallback swatches match each other, not the literal control. |

The [native CI comparison](https://github.com/amirkabiri/chvm/actions/runs/47525027139) verified the cascade on both desktop hosts. It used disposable profiles and a local fixture. Test rendering, playback, remote controls, and other platform-specific behavior on the actual TV before shipping.
