# Testing older Chromium on Apple Silicon

This is research, not a new supported range. The ordinary Mac ARM64 catalog still starts at milestone 93. The currently shipped [native render evidence](verified-browser-coverage.md) covers named Chromium 108 and 138 snapshots, not every version between them.

| Candidate | Exact archived bundle metadata | What we haven't verified |
| --- | --- | --- |
| Native ARM64 | `Mac_Arm/882387`, Chromium `92.0.4506.0`; [archive inspection on macOS](https://github.com/amirkabiri/chvm/actions/runs/47625926776/job/146007237819) | Launch, rendering and runtime sandbox behavior |
| Intel x64, Rosetta candidate | `Mac/378085`, Chromium `50.0.2661.0`; main app, framework and selected helper are x86_64 | Launch, rendering and actual translation on Apple Silicon |

These are exact Chromium **snapshot revisions**, not the similarly numbered Google Chrome stable releases. [Chromium's archive notes](https://www.chromium.org/getting-involved/download-chromium/#downloading-old-builds-of-chrome--chromium) explain the distinction. [Apple documents general-purpose Rosetta through macOS 27](https://developer.apple.com/news/?id=w5ngl9k2). That does not guarantee a build will start on a particular Mac.

## Verification sequence

1. Verify the official archive bytes, executable architecture and declared version. Stage the complete bundle in a temporary tree, preserving the original files and reviewed in-bundle framework links. Check its static signature without re-signing it. These checks do not launch the browser or prove it can run.
2. For runtime testing, use a fresh disposable macOS guest whose host configuration exposes [no virtual network devices](https://developer.apple.com/documentation/virtualization/vzvirtualmachineconfiguration/networkdevices). Transfer only the verified artifact and inert fixture, without a shared writable host directory or personal account. Confirm that a loopback-only test server works inside the guest and no external network interface is attached. Leave macOS and Chromium security settings unchanged.
3. Test the ARM build first. Require the expected browser version, actual native execution, and a rendered local page in a fresh profile. Test M50 separately on an eligible guest with Rosetta already available and verified translation. [Old headless mode started at milestone 59 on Mac](https://developer.chrome.com/docs/automation-and-testing/headless-chrome-shell); M50 needs a GUI test. Never install or activate Rosetta automatically.
4. Only after a successful trial, offer the verified build by explicit exact revision, without changing the other architecture's selection or existing installs. Use more verified milestone samples to fill gaps rather than claiming a continuous range.

## Local fixture (does not launch a browser)

Inside that independently disconnected guest, the [fixture](../scripts/fixtures/historical-mac-loopback.mjs) can serve a local 120px layout check for `arm92` or `intel50`. It binds only to loopback and reports the version the page presents. The transport tests use synthetic reports; neither a report nor the loopback bind proves the guest is disconnected, that the intended binary ran, or that a browser sandbox is active. In a later authorized run, keep the GUI test tab visible on M50 and the M92 browser session alive until a report arrives. M92's [one-shot DOM mode](https://chromium.googlesource.com/chromium/src/+/refs/tags/92.0.4506.0/headless/app/headless_shell.cc) can exit before the asynchronous report.

The hosted [inert macOS test](https://github.com/amirkabiri/chvm/actions/runs/47626236438/job/146008204960) denied local connections but could not apply a nested profile. We did not launch Chromium there. A virtual machine with no network device avoids depending on a second process sandbox; neither candidate has been qualified in that VM yet. Follow [#142](https://github.com/amirkabiri/chvm/issues/142) for progress.
