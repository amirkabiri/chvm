# Windows Chromium 70 preview

The preview is off by default. It is limited to native AMD64 Windows with
AMD64 Node, and to Chromium **70.0.3538.0**, revision **587811**. It is an
archived Chromium snapshot, not Google Chrome Stable or a supported daily
browser.

In a Windows PowerShell terminal:

```powershell
$env:CHVM_WINDOWS_HISTORICAL_PREVIEW = '1'
chvm ls
chvm install 587811
chvm which 587811
```

Use the exact revision or full four-part version to install. This does not
modify the normal catalog or change how version selectors for its rows work.
If a normal row already owns that label or revision, chvm will not replace it.
Remove the environment variable to stop using the preview; uninstall remains
available for its managed installation.

```
chvm open 587811
```

This command intentionally refuses to launch the preview, even with a valid
existing installation. Separate research verified
[a local render with the exact binary](https://github.com/amirkabiri/chvm/actions/runs/49031604544/job/150816687046),
not launch through the packaged chvm command. No other historical Windows
versions, architectures, or operating systems are added by this preview.
