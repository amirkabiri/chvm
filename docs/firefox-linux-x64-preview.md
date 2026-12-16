# Mozilla Firefox Linux x64 preview

chvm manages these exact Mozilla Firefox ESR builds (en-US), verified on stock Ubuntu 22.04 and 24.04 x64:

| Exact selector | Mozilla build ID | Managed render |
| --- | --- | --- |
| `140.0esr` (historical) | `20250617121454` | [Ubuntu 22.04 x64](https://github.com/amirkabiri/chvm/actions/runs/47709119407/job/146270416729) · [Ubuntu 24.04 x64](https://github.com/amirkabiri/chvm/actions/runs/48752548862/job/149871675977) |
| `153.8.0esr` | `20261117185949` | [Ubuntu 22.04 x64](https://github.com/amirkabiri/chvm/actions/runs/47709119407/job/146270416796) · [Ubuntu 24.04 x64](https://github.com/amirkabiri/chvm/actions/runs/48752548862/job/149871676385) |
| `153.9.0esr` | `20261202012535` | [Ubuntu 22.04 x64](https://github.com/amirkabiri/chvm/actions/runs/48079659224/job/147523915956) · [Ubuntu 24.04 x64](https://github.com/amirkabiri/chvm/actions/runs/48752548862/job/149871676485) |

Use these pinned builds only on trusted test content, in an isolated environment with a disposable profile. The smoke tests ran Firefox as a non-root user in a loopback-only network namespace and verified a local render with content-process sandboxing active. Ubuntu 24.04 also reported a PID-namespace denial; the tests verify the measured content-process protections, not identical internal isolation to 22.04. chvm does not manage or disable Firefox's own updater.

Requirements: Linux x86-64, Node.js 20 or newer, a non-root user, GNU tar at `/usr/bin/tar`, `xz`, and Firefox's normal runtime libraries (e.g. GTK 3 on Ubuntu). Use a user-owned `CHVM_HOME` that is not group- or world-writable. The installer verifies the exact Mozilla archive's pinned size and SHA-256 before placing it under `CHVM_HOME/providers/firefox-mozilla/linux64/<selector>`. The pins can coexist there.

Use chvm [1.12.0](https://www.npmjs.com/package/chvm/v/1.12.0) or newer for `153.9.0esr`. Earlier pins remain available.

```sh
chvm install 153.9.0esr --provider firefox-mozilla
chvm which 153.9.0esr --provider firefox-mozilla
chvm which 153.9.0esr --provider firefox-mozilla --json
```

`which` returns the absolute executable path, or schema-versioned JSON with Mozilla's build ID, without starting Firefox. There is no managed `uninstall`, moving alias, or `--no-cache`. See the launch section for the one supported pin. These tests do not establish compatibility with Cypress or Playwright. For disposable tests, use a fresh `CHVM_HOME` so cleanup is confined to that directory.

## Open Firefox

Only Firefox ESR `153.9.0esr` can be opened through chvm. Use a non-root graphical Linux x64 session. The packaged CLI was tested on Ubuntu 24.04 x64 with a private X11 display; macOS, Windows, Wayland-only sessions, and other ESR versions were not verified for managed launch.

```sh
preview_home="$(mktemp -d)" &&
  test -n "$preview_home" &&
  CHVM_HOME="$preview_home" chvm install 153.9.0esr --provider firefox-mozilla &&
  CHVM_HOME="$preview_home" chvm open 153.9.0esr --provider firefox-mozilla
```

Run the block together. If setup or install fails, stop rather than running `open` separately.

`open` checks the exact installed files and launches a blank page. It never installs or substitutes a browser. “Launch dispatched” means Firefox started as a process, not that its window is ready. If the installed files changed, repeat the commands with a new empty private `CHVM_HOME` and leave the old installation alone. chvm does not disable Firefox’s own updater.

Each open creates and retains a fresh profile under `CHVM_HOME/providers/firefox-mozilla/linux64/launch-profiles/`. It does not reuse the previous session. After closing all Firefox windows from the dedicated test home, you can remove that disposable home. Do not delete your normal Firefox profile. Distinct profiles are not a guarantee about how the desktop routes later URLs.

[GUI verification](https://github.com/amirkabiri/chvm/actions/runs/49005801572/job/150732965403) used the same managed install for two visible windows and a third launch after normal close. All three rendered separate loopback pages with content-process sandboxing active. Use trusted local test content and an isolated test environment.

## Reproduce a CSS fallback

[Firefox 146 added `contrast-color()`](https://www.firefox.com/en-US/firefox/146.0/releasenotes/). On a black background, put the literal fallback before the newer declaration:

```css
.notice {
  background: black;
  color: white;
  color: contrast-color(black);
}
```

The [isolated comparison](https://github.com/amirkabiri/chvm/actions/runs/47715238016) tested both black and white backgrounds and checked the resulting pixels. Firefox 140.0esr inherited the page color when the new declaration stood alone. Firefox 153.8.0esr chose the expected contrast directly. Both builds rendered the literal fallback correctly when it was present. Use the [fixture source](https://github.com/amirkabiri/chvm/blob/b343bc0807a2a3f13c43900fb4280f8b69aa5983/tests/smoke/firefox_linux_loopback.py) to adapt this check for your own local page; use trusted test content and disposable profiles.

See Mozilla's [140.0esr archive and checksum](https://archive.mozilla.org/pub/firefox/releases/140.0esr/), [153.8.0esr archive and checksum](https://archive.mozilla.org/pub/firefox/releases/153.8.0esr/), [153.9.0esr archive and checksum](https://archive.mozilla.org/pub/firefox/releases/153.9.0esr/), and the [multi-browser roadmap](multi-browser-roadmap.md).
