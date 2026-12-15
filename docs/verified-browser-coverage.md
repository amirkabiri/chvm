# Verified browser coverage

This table records observed results, not every browser or catalog entry. An official download or successful install is not proof that a browser launched. The native workflows use local fixtures, isolated profiles, and stock browser security.

| Browser / source | Exact build or revision | Host | Observed |
| --- | --- | --- | --- |
| Chromium snapshot, managed by chvm | `1048383`; binary `108.0.5306.0` | Apple Silicon macOS, Windows x64 | [Rendered the local CSS fallback fixture](https://github.com/amirkabiri/chvm/actions/runs/47525027139). |
| Chromium snapshot, managed by chvm | `1465706`; binary `138.0.7204.0` | Apple Silicon macOS, Windows x64 | [Rendered the local CSS fixture](https://github.com/amirkabiri/chvm/actions/runs/47525027139). A [separate native test](https://github.com/amirkabiri/chvm/actions/runs/47525217723) also verified a visible window via `chvm open`. |
| Chromium preview, managed by chvm | `93.0.4532.0` (`888991`) | Ubuntu 22.04 x64, X11 | [Packed `chvm install`, `which` and `open`](https://github.com/amirkabiri/chvm/actions/runs/49392077924/job/152018689698) verified offline reuse, an owned window and 137px local render with a restricted live renderer. Available in chvm 1.21.0+. [Ubuntu 24.04 did not pass](https://github.com/amirkabiri/chvm/actions/runs/49471362581/job/152292299747). |
| Chrome for Testing preview, managed by chvm | `156.0.8078.80` and `158.0.8127.107` | Ubuntu 22.04 x64 | [Managed runner CI](https://github.com/amirkabiri/chvm/actions/runs/47573367436) checks the exact paths, canvas fallback/native pixel, and target sandbox with pinned Playwright and Cypress. |
| Mozilla Firefox ESR preview, managed by chvm | `140.0esr` (en-US) | Ubuntu 22.04 x64 | [Packed chvm installed, located and rendered the local fixture](https://github.com/amirkabiri/chvm/actions/runs/47527565680/job/145697402037) with content-process sandboxing active. No managed open/uninstall. |
| Mozilla Firefox ESR preview, managed by chvm | `153.8.0esr` (en-US) | Ubuntu 22.04 x64 | [Packed chvm installed, located and rendered the local fixture](https://github.com/amirkabiri/chvm/actions/runs/47709119407/job/146270416796) in a loopback-only namespace with content-process sandboxing active. No managed open/uninstall. |
| Mozilla Firefox ESR preview, managed by chvm | `153.9.0esr` (en-US) | Ubuntu 22.04 x64 | [Packed chvm verified offline reuse and a local render](https://github.com/amirkabiri/chvm/actions/runs/48079659224/job/147523915956) in a loopback-only namespace with content-process sandboxing active. This run did not exercise `chvm open`. |
| Mozilla Firefox ESR, managed graphical launch | `153.9.0esr` (en-US) | Ubuntu 24.04 x64, private X11 | [Packaged `chvm open` rendered loopback pages](https://github.com/amirkabiri/chvm/actions/runs/49005801572/job/150732965403) in two visible windows and a third launch after normal close, with content-process sandboxing active. |
| Mozilla Firefox ESR, local WebDriver canary | `140.0esr` (en-US), geckodriver `0.37.1` | GitHub-hosted Ubuntu 22.04 and 24.04 x64 | Published chvm 1.8.0 located the managed binary. [WebDriver verified](https://github.com/amirkabiri/chvm/actions/runs/47588171696) the live process, loopback click, layout, and canvas pixel. |
| Microsoft Edge, system install | `158.0.4370.45` | Windows x64 | [Read-only detection through the npm-installed CLI verified](https://github.com/amirkabiri/chvm/actions/runs/47527106904). No install or launch; use `chvm detect`. |
| Apple Safari, system install | `27.2` | Apple Silicon macOS | [Read-only detection through the npm-installed CLI verified](https://github.com/amirkabiri/chvm/actions/runs/47527106904). Safari Technology Preview was absent; no install or launch tested. |

The Firefox WebDriver canary used fresh profiles in a loopback-only network namespace on hosted Ubuntu 22.04 image `20261129.378.1` and Ubuntu 24.04 image `20261129.29.1`. On each, one observed managed Firefox web-content process ran in seccomp mode 2 with one extra filter versus the harness and `NoNewPrivs=1`. Ubuntu 24.04 also logged an internal namespace denial (`EPERM`). This is evidence for the exact fixture and versions above, not equivalent isolation, general Firefox support, or a Firefox test with Cypress or Playwright.

A separate [packed CLI comparison](https://github.com/amirkabiri/chvm/actions/runs/47932265067) installed and located Firefox `140.0esr` and `153.8.0esr` on the same stock Ubuntu 22.04 and 24.04 x64 images, then verified offline reuse. Both versions rendered the 192×96 loopback fixture on both images. The older build needed a literal `contrast-color()` fallback; the newer build rendered the native result. Each test observed the same content-process seccomp and `NoNewPrivs` checks described above, and both 24.04 jobs logged the namespace denial. This comparison did not use WebDriver or change the default CI runner.

On GitHub-hosted Apple Silicon macOS 27.0.1 (build `26A434`, image `20261123.0387.2`), separate fresh runners verified both headless renders. [Chromium 108](https://github.com/amirkabiri/chvm/actions/runs/47678103526/job/146172502034) (`1048383`, `108.0.5306.0`, `chvm@1.10.11`) used the literal CSS fallback. [Chromium 138](https://github.com/amirkabiri/chvm/actions/runs/47664223437/job/146128439594) (`1465706`, `138.0.7204.0`, `chvm@1.10.10`) rendered `color-mix()` natively. Each canary verified the published npm package, installed and located the native ARM64 executable, and rendered a loopback fixture. Neither tested `chvm open` on macOS 27 or both versions in the same desktop session.

## Older Chromium on Apple Silicon

The ordinary macOS ARM64 catalog starts at Chromium 93. With the [Apple Silicon Early Access preview](apple-silicon-host-preview.md) enabled, [packaged CLI checks](https://github.com/amirkabiri/chvm/actions/runs/49145310623/job/151179484033) verified installation and executable lookup for the Chromium 50 Intel and Chromium 92 ARM64 pins. That run did not start either browser.

On stock macOS 15.8.3 arm64, [published chvm 1.20.5 installed Chromium 70](https://github.com/amirkabiri/chvm/issues/142#issuecomment-7705714729) with the preview enabled and the same `chvm install 70` command as the README. It selected Intel Chromium `70.0.3538.0`; CI did not launch it. Separately, Chromium 70 opened on one physical M1. On that Mac, Chromium 50 opened a blank window and Chromium 80 closed before its toolbar appeared; those [launch issues](https://github.com/amirkabiri/chvm/issues/353) remain open.

## Windows and Linux historical qualification (research only)

These exact stock-runner results do not add builds to chvm's catalog or establish general host compatibility. Track [product qualification in #375](https://github.com/amirkabiri/chvm/issues/375).

| Exact snapshot | Host and architecture | Observed |
| --- | --- | --- |
| Chromium `50.0.2661.0`, revision `378086` | Windows x64 runner, x86 browser binary | The [direct-binary fixture](https://github.com/amirkabiri/chvm/actions/runs/49031604544/job/150816687375) produced a visible window and a 97px local render with a restricted same-image renderer. This was not a managed chvm launch. |
| Chromium `70.0.3538.0`, revision `587811` | Windows x64 runner, native x64 browser binary | The [direct-binary headless fixture](https://github.com/amirkabiri/chvm/actions/runs/49031604544/job/150816687046) rendered the 97px local page with a restricted same-image renderer. This run did not test a GUI or a released install route. |
| Chromium `80.0.3987.0`, revision `722276` | Ubuntu 22.04 x64 | [The direct test](https://github.com/amirkabiri/chvm/actions/runs/49473842081/job/152300514141) observed an owned window, the local request and a live restricted renderer, but neither expected layout nor pixels. Not a usable preview. |
| Chromium `92.0.4506.0`, revision `882387` | Ubuntu 24.04 x64 | The [static preflight](https://github.com/amirkabiri/chvm/actions/runs/49172804022/job/151267311973) matched the archive hash, expected ELF interpreter, 33 direct shared-library names and 45 required version definitions. The static check did not execute the browser or loader. A [separate isolated Ubuntu 24.04 launch](https://github.com/amirkabiri/chvm/actions/runs/49218199392/job/151413453498) verified the reported version, then aborted in zygote initialization before the first local page request. The [Ubuntu 22.04 attempt](https://github.com/amirkabiri/chvm/actions/runs/49036206077) also aborted before a verified render. |

## Windows Chromium 76 CSS fallback research

On [GitHub-hosted Windows x64](https://github.com/amirkabiri/chvm/actions/runs/47596572041/job/145914831777), published chvm 1.8.5 installed and located two official Chromium snapshots from a disposable numeric catalog. The same local CSS `max()` fixture gave different results:

| Snapshot revision | Running Chromium | CSS `max()` | Width |
| --- | --- | --- | --- |
| `664998` | `76.0.3809.0` | Unsupported | 100px fallback |
| `1048383` | `108.0.5306.0` | Supported | 140px |

The harness confirmed both AMD64 binaries and observed one same-image renderer per browser with lower integrity and a restricting SID relative to its broker. The successful run sampled during the local response because the earlier attempt did not observe the older broker after navigation. This is desktop research only. Revision `664998` is not in the ordinary catalog; the [isolated research pilot](historical-snapshot-access.md) only installs and locates it. The result does not establish Smart TV support, host-wide network isolation, or complete sandbox coverage.

## Not supported by the current preview

Chrome for Testing is limited to those two Linux x64 pins. The 158 build was investigated on [macOS ARM64](https://github.com/amirkabiri/chvm/pull/49) and [Windows x64](https://github.com/amirkabiri/chvm/pull/53), but native acceptance did not pass without changing stock security settings. Neither platform is advertised for this provider. The Chromium snapshot installs tested on those hosts are separate and remain supported for the cases above.

On [stock GitHub-hosted Ubuntu 24.04 x64](https://github.com/amirkabiri/chvm/actions/runs/47532447151/job/145712425682), the managed preview installed and located Chrome for Testing `158.0.8127.107`. Playwright reported `No usable sandbox!`, and Cypress lost the browser before connecting. Neither rendered. The [Ubuntu 22.04 control](https://github.com/amirkabiri/chvm/actions/runs/47532447151/job/145712426006) passed both runners with the same build. Chrome 156 was not tested on 24.04 in that run.

A separate [stock-browser control](https://github.com/amirkabiri/chvm/actions/runs/49221836208/job/151424992181) verified preinstalled Google Chrome `158.0.8127.88` on Ubuntu 24.04 x64 image `20261129.29.1`, kernel `7.0.0-1018-aws`. On the same runner, it rendered the 137px loopback fixture headless and under Xvfb; both renderers were identified from the browser trace and ran with `NoNewPrivs`, seccomp mode 2, and an additional filter. This is not the managed Chrome for Testing `158.0.8127.107` binary, not a Playwright/Cypress run, and not evidence to move the managed recipe to Ubuntu 24.04.

On stock GitHub-hosted Ubuntu 26.04 x64, [the Playwright quickstart canary](https://github.com/amirkabiri/chvm/actions/runs/47586926907/job/145884020172) verified the public example ZIP and installed and located both exact builds with chvm 1.8.0. Both builds failed to launch on the runner's default security settings (`No usable sandbox!`), before the page could render. Cypress was not tested on 26.04. The verified runner remains Ubuntu 22.04 x64. GitHub [plans to start brownouts on March 23, 2027, and retire the hosted Ubuntu 22.04 image on April 17, 2027](https://github.com/actions/runner-images/issues/14254); a hosted successor for this recipe has not been verified. See the [runner evaluation plan](ci-runner-successor.md) for the untested candidates.

**Linux ARM64 (direct diagnostic only).** On [GitHub-hosted Ubuntu 22.04 ARM64](https://github.com/amirkabiri/chvm/actions/runs/47607537891/job/145949479786), Chrome for Testing `158.0.8127.107` rendered the local fixture at 137px on unchanged image `20261129.207.1` as a non-root user. The job verified the official archive’s pinned size and SHA-256 and the native AArch64 ELF. Chrome reported adequate sandboxing, and one observed renderer had seccomp filtering and `NoNewPrivs` enabled. The same build [failed before rendering on stock Ubuntu 24.04 ARM64](https://github.com/amirkabiri/chvm/actions/runs/47532632551/job/145712998526) with `No usable sandbox!`.

[Managed ARM64 remains disabled](https://github.com/amirkabiri/chvm/issues/63); neither Playwright nor Cypress ran on ARM64 in these checks. The April 17, 2027 retirement also applies to the hosted Ubuntu 22.04 ARM64 runner, and [Cypress requires Ubuntu 24.04 or newer on ARM64](https://docs.cypress.io/app/get-started/install-cypress#system-requirements).

Desktop tests do not establish Smart TV device support. See the [CSS fallback example](compatibility-color-mix.md) for what the two Chromium snapshots actually demonstrate.
