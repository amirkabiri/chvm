# Windows Chromium 70: maintainer test fixture

This opt-in is for maintainers and CI only while a Windows `chvm eap`
option is pending. It is off by default, and is not the public preview
interface. It needs native AMD64 Windows installed at `C:\Windows`, AMD64
Node, and a working stock PowerShell/WMI architecture probe. If the host
cannot be verified, the normal catalog and providers still work.

The only added build is Chromium **70.0.3538.0**, revision **587811**.
It is an archived Chromium snapshot, not Google Chrome Stable or a
supported daily browser.

To exercise the package locally on a qualifying Windows test host:

```powershell
$env:CHVM_WINDOWS_HISTORICAL_PREVIEW = '1'
chvm ls
chvm install 587811
chvm which 587811
```

Use the exact revision or full four-part version to install. The preview
does not rewrite the catalog. If an ordinary row already uses the same
full version with a **different revision**, it remains the ordinary
selection and `install` and `open` still take the ordinary paths.
If any ordinary row uses the **exact reserved revision 587811** on
Windows, the preview is not listed and installation and launch of that
revision are refused, even when the gate is off or an older receipt
exists. This avoids confusing an ordinary receipt for the reviewed pin.
Remove the environment variable to stop using the preview; uninstall
remains available for its managed installation.

`chvm open 587811` intentionally refuses to launch the preview, even
with a valid existing installation. Separate research verified
[a local render with the exact binary](https://github.com/amirkabiri/chvm/actions/runs/49031604544/job/150816687046),
not launch through the packaged chvm command. No other historical Windows
versions, architectures, or operating systems are added by this preview.
