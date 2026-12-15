# Chromium 93 preview on Ubuntu Linux

This is one exact Chromium snapshot, **93.0.4532.0 (revision 888991)**, for non-root **Ubuntu 22.04 x64**. Launch requires an X11 graphical session. It does not change the default Chromium provider or add support for 50–92.

Start from an empty, private, separate `CHVM_HOME` so the snapshot and profiles do not mix with everyday browser data:

```sh
preview_home="$(mktemp -d)" &&
  test -n "$preview_home" &&
  export CHVM_HOME="$preview_home" &&
  chvm install 93 --provider chromium-linux-preview &&
  chvm which 93 --provider chromium-linux-preview &&
  chvm open 93 --provider chromium-linux-preview
```

If the temporary directory setup fails, stop. Don't run the commands individually against your usual home.

`open` uses a fresh private profile and opens `about:blank`; it never installs automatically. Keep the normal browser sandbox and use only trusted local compatibility test pages, preferably in a disconnected test session. The CLI does not block external network routes for you. This is an old browser, not an everyday browser.

The preview verifies the installed files before handing off a launch; it does not defend against other software running as the same OS user. The launch message means the process started, not that a window is ready. `ls` and `uninstall` do not manage this preview yet. Close the browser before disposing of the dedicated test home. If an install was interrupted or a receipt does not match, use a new private test home rather than reusing uncertain files.
