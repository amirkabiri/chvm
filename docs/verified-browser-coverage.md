# Verified browser coverage

This table records observed results, not every browser or catalog entry. An official download or successful install is not proof that a browser launched. The native workflows use local fixtures, isolated profiles, and stock browser security.

| Browser / source | Exact build or revision | Host | Observed |
| --- | --- | --- | --- |
| Chromium snapshot, managed by chvm | `1048383`; binary `108.0.5306.0` | Apple Silicon macOS, Windows x64 | [Rendered the local CSS fallback fixture](https://github.com/amirkabiri/chvm/actions/runs/47525027139). |
| Chromium snapshot, managed by chvm | `1465706`; binary `138.0.7204.0` | Apple Silicon macOS, Windows x64 | [Rendered the local CSS fixture](https://github.com/amirkabiri/chvm/actions/runs/47525027139). A [separate native test](https://github.com/amirkabiri/chvm/actions/runs/47525217723) also verified a visible window via `chvm open`. |
| Chrome for Testing preview, managed by chvm | `158.0.8127.107` | Ubuntu 22.04 x64 | [Playwright and Cypress passed](https://github.com/amirkabiri/chvm/actions/runs/47523751933), using the path returned by `chvm which`. |
| Mozilla Firefox ESR, supplied binary | `140.0esr` | Ubuntu 22.04 x64 | [Rendered the isolated fixture](https://github.com/amirkabiri/chvm/actions/runs/47526133870) with content-process seccomp active. Not a chvm-managed install. |

| Microsoft Edge, system install | `158.0.4370.45` | Windows x64 | [Read-only discovery verified](https://github.com/amirkabiri/chvm/actions/runs/47526585072). No install, launch, or user-facing command in this proof. |
| Apple Safari, system install | `27.2` | Apple Silicon macOS | [Read-only discovery verified](https://github.com/amirkabiri/chvm/actions/runs/47526585072). Safari Technology Preview was absent; no install or launch tested. |

## Not supported by the current preview

Chrome for Testing is a single Linux x64 pin. The same official build was investigated on [macOS ARM64](https://github.com/amirkabiri/chvm/pull/49) and [Windows x64](https://github.com/amirkabiri/chvm/pull/53), but native acceptance did not pass without changing stock security settings. Neither platform is advertised for this provider. The Chromium snapshot installs tested on those hosts are separate and remain supported for the cases above.

Desktop tests do not establish Smart TV device support. See the [CSS fallback example](compatibility-color-mix.md) for what the two Chromium snapshots actually demonstrate.
