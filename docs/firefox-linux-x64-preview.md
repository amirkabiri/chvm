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

`which` returns the absolute executable path, or schema-versioned JSON with Mozilla's build ID, without starting Firefox. There is no managed `open`, `uninstall`, moving alias, or `--no-cache`. These tests do not establish compatibility with Cypress or Playwright. For disposable tests, use a fresh `CHVM_HOME` so cleanup is confined to that directory.

## Proposed managed launch (not shipped)

The first `chvm open <exact> --provider firefox-mozilla` candidate targets stock Ubuntu 24.04 x64 with Mozilla ESR `153.9.0esr`. It would open a blank page as the current non-root user. Require an explicit provider and an already installed, exact version. Never auto-install, use a browser from `PATH`, reuse a user's profile, or accept Chromium flags such as `--disable-cors`. Leave existing Chromium behavior unchanged.

**Install identity is not launch identity.** The current `which` checks the receipt, application metadata and ELF headers; it does not rehash installed files. A stale receipt can survive a same-version change to `firefox-bin`, a bundled library, or browser resources. For the first launchable pin, derive a bounded list of file paths, lengths and SHA-256 hashes from the already verified Mozilla archive. Review a reproducible derivation; don't generate this list from the local installation or a self-reported browser version. At launch, compare the installed tree using regular no-follow file handles, check type, ownership and safe permissions, and refuse extra files or changed content. Measure admission separately from browser startup, recording both the first pass and an immediate reread. Treat this as detection of an altered install, not protection against a hostile process already running as the same user. Leave older pins and install/locator behavior unchanged. If Firefox updates the tree, refuse the next launch without changing Mozilla's updater or host policy. To recover, use a new empty private `CHVM_HOME`, install the same exact pin there, and retry with that home. Installing into the old slot does not replace it; leave that slot and its profiles untouched.

**Profiles and results.** Allocate one new owner-only profile per launch under the admitted chvm provider directory. Use an absolute binary and argument array without a shell. Keep Firefox's default protections and do not pretend that profile separation blocks later OS URL remoting. On dispatch failure, clean up only the newly allocated unused profile. Every successful dispatch creates a new owner-only profile under `CHVM_HOME/providers/firefox-mozilla/linux64/launch-profiles/`; it does not reuse the previous session. Profiles are retained even after the CLI returns, because Firefox can still be running. Use a dedicated test home. Clean up its disposable profiles only after closing all Firefox windows launched from that home; do not delete profiles from another installation. Report dispatch, not render success, and never print a user's profile contents.

**Release gate.** Use the packaged CLI, first with inert negative tests (missing or altered install, unsupported selector/host, root and Chromium-only flags). Prove refusal does not dispatch a process or change the old install and profiles, and that a clean verified home passes. Then run two CLI-dispatched instances in a loopback-only session, with separate private profiles and exact executable/build evidence, keeping an existing fixture-owned instance untouched. Use the same test home for both launches. After normal close, recheck the installed files and prove a third launch works with a new profile without removing the first two. Verify independent markers and Firefox content-process sandbox evidence, as in the [pre-CLI fixture](https://github.com/amirkabiri/chvm/actions/runs/48968991761/job/150615232632). That fixture is headless evidence only. Test normal GUI dispatch separately on a stock Linux display before advertising it. No macOS, Windows, arbitrary URL, Playwright or Cypress claim follows from these tests.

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
