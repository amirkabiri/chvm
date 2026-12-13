# Windows Chromium 70: Early Access maintainer preview

This preview is off by default. The shell switch below is for maintainers and
CI until Windows can save this safely through `chvm eap`. The only added
build is archived Chromium **70.0.3538.0**, revision **587811**. This is
not Google Chrome Stable and does not add Windows Chromium 50–92 as a range.

Requires native AMD64 Windows and Node on a stock `C:\Windows` installation
with working PowerShell and WMI. Before opening, chvm also checks the direct
managed directories and their Windows permissions. Use the usual chvm home
in your own private local NTFS user profile. A shared, redirected or unverified
home may still list and install the snapshot but cannot open it.

Use a trusted local test page only. Do not use this old browser for ordinary
web browsing or enter credentials. The CI runner blocks external connections
for its tests; chvm does **not** configure a firewall on your PC.

```powershell
$env:CHVM_WINDOWS_HISTORICAL_PREVIEW = '1'
chvm ls
chvm install 587811
chvm which 587811
chvm open 587811
```

`open` requires the exact managed installation first, starts at `about:blank`
with a new private profile directory, and refuses `--disable-cors`. Removing
the shell override disables new launches; uninstall remains available. An
ordinary cached row with the same full version at a **different revision**
keeps its ordinary path. An ordinary row or old receipt does not grant
permission to launch the **reserved revision 587811** on Windows.

Qualification is limited to the verified Windows Server 2025 x64 Actions host.
No other Windows build, OS version or architecture is claimed by this preview.
