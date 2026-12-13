# Testing older Chromium on Apple Silicon

The ordinary Mac ARM64 catalog starts at milestone 93. The shipped [Apple Silicon Early Access preview](apple-silicon-host-preview.md) exposes older snapshots from milestone 50 through the normal commands. That is install availability, not a claim that every build launches or renders. This page records the research evidence and test plan.

| Candidate | Exact archived bundle metadata | What we haven't verified |
| --- | --- | --- |
| Native ARM64 | `Mac_Arm/882387`, Chromium `92.0.4506.0`; [archive inspection on macOS](https://github.com/amirkabiri/chvm/actions/runs/47625926776/job/146007237819) | Launch, rendering and runtime sandbox behavior |
| Intel x64 via Rosetta | `Mac/378085`, Chromium `50.0.2661.0`; main app, framework and selected helper are x86_64 | A usable browser window and successful rendering |

On one physical M1, M50 started under Rosetta but showed a blank window, M70 opened, and M80 did not reach a usable window. See the [launch investigation](https://github.com/amirkabiri/chvm/issues/353). Separately, [native CI render evidence](verified-browser-coverage.md) covers named M108 and M138 snapshots, not the range between them.

These are exact Chromium **snapshot revisions**, not the similarly numbered Google Chrome stable releases. [Chromium's archive notes](https://www.chromium.org/getting-involved/download-chromium/#downloading-old-builds-of-chrome--chromium) explain the distinction. [Apple documents general-purpose Rosetta through macOS 27](https://developer.apple.com/news/?id=w5ngl9k2). That does not guarantee a build will start on a particular Mac.

**Where the ARM archive starts.** In the project's [December 7, 2026 listing check](https://github.com/amirkabiri/chvm/issues/142#issuecomment-7481023049), the public `Mac_Arm/` prefix had no objects from the selected M50 revision `378085` up to, but excluding, `882387`. The extended query found `882387` as its first browser ZIP. [Chrome 87 shipped native Apple M1 support](https://chromereleases.googleblog.com/2020/11/stable-channel-update-for-desktop_17.html), but that was a Google Chrome release, not evidence of an M87 Chromium snapshot in this archive.

## Native coverage test ladder

The four entries below already exist in the ordinary ARM catalog. An archive-only check read the exact bundle plist and the main executable and framework headers. Each header declares ARM64 and a macOS 11.0 minimum. The plists declare older minimums, which do not describe the ARM64 binary's target. These are declarations, not evidence that any of the four launches on macOS 11 or later.

| Milestone | Exact snapshot revision | Catalog label | Version declared in archive |
| --- | --- | --- | --- |
| 93 | `894099` | `93.0.4548.0` | `93.0.4548.0` |
| 96 | `920553` | `96.0.4640.2` | `96.0.4640.0` |
| 100 | `963820` | `100.0.4855.0` | `100.0.4855.0` |
| 104 | `1012729` | `104.0.5112.101` | `104.0.5112.0` |

See the [recorded object generations and checksums](research/apple-silicon-native-archive-anchors.json) and [partial inspection results](research/apple-silicon-native-anchor-headers.json). The range reads checked each HTTP 206 response against the pinned generation and object metadata, used the ZIP directory to locate the three exact members, and checked the complete plist against its member CRC. They did not verify the complete ZIP checksum, test launch, or change the catalog labels.

Use the already-rendered M108 snapshot as a control in the same offline guest before testing M92. Then test the ordinary floor at M93 and a midpoint at M100. Use M96 and M104 to narrow gaps if outcomes differ; a pass at either endpoint does not imply anything about the builds between them. Keep the Intel/Rosetta track separate. Use the reported M70 launch as a comparison point, not as controlled render evidence for the other builds.

The [moving upstream ARM pointer](https://storage.googleapis.com/chromium-browser-snapshots/Mac_Arm/LAST_CHANGE) returned revision `1763829` in the same check. Its generation-pinned archive returned HTTP 200 with matching headers, but it is not in chvm's ordinary catalog. This observation is not a valid reason to change chvm's `latest` alias or claim that this is the latest stable Chrome release.

## Verification sequence

1. Verify the official archive bytes, executable architecture and declared version. Stage the complete bundle in a temporary tree, preserving the original files and reviewed in-bundle framework links. Check its static signature without re-signing it. These checks do not launch the browser or prove it can run.
2. For runtime testing, use a fresh disposable macOS guest whose host configuration exposes [no virtual network devices](https://developer.apple.com/documentation/virtualization/vzvirtualmachineconfiguration/networkdevices). Transfer only the verified artifact and inert fixture, without a shared writable host directory or personal account. Confirm that a loopback-only test server works inside the guest and no external network interface is attached. Leave macOS and Chromium security settings unchanged.
3. Test the ARM build first. Require the expected browser version, actual native execution, and a rendered local page in a fresh profile. Test M50 separately on an eligible guest with Rosetta already available and verified translation. [Old headless mode started at milestone 59 on Mac](https://developer.chrome.com/docs/automation-and-testing/headless-chrome-shell); M50 needs a GUI test. Never install or activate Rosetta automatically.
4. Only after a successful trial, record native runtime support for that exact revision. Keep Early Access install availability distinct from launch verification, and do not infer support for neighboring milestones.

**M92 manual staging requirement.** An inert test of the ordinary archive extractor found that it treats a ZIP link entry as a regular file. This is separate from the Early Access staging path. For M92, preserve and verify the six exact framework links using the layout checked by the [pinned static inspection script](../scripts/stage-mac-arm-historical-archive.py). That script removes its temporary bundle by default and does not launch Chromium. Do not use ordinary installation as the preparation step for this runtime trial.

**M50 staging requirement.** Use the same static script with `--intel-m50` and the exact local `Mac/378085` ZIP. Its older framework layout has no symlinks. The helper checks the archive digest, staged bundle version and x86_64 headers, and removes the temporary bundle by default. It does not launch Chromium, invoke Rosetta, or add catalog support.

## Admit and transfer an offline run

Prepare the tools before the final disconnected boot. Bring a supported, checksum-verified [macOS ARM64 Node.js build](https://nodejs.org/en/download/archive) for the fixture, and verified Python 3 if archive layout checks will run in the guest. Compile and hash separate ARM64 and x86_64 copies of the [inert translation probe](../scripts/probe-mac-translation.c) on a trusted build machine with the [Apple toolchain](https://developer.apple.com/documentation/apple-silicon/building-a-universal-macos-binary); do not depend on downloading developer tools in the guest. Transfer required tools with the same read-only procedure as the test files. After removing the disk, verify the hashes and check that Node reports `arm64`. If a required tool is missing or asks to download a component, stop and prepare the tools again without reconnecting this guest.

Use a clean disposable guest with no personal account or ordinary browsing profile. Before launching Chromium, record the host VM settings showing zero network devices and, after boot, confirm the guest has only loopback for connectivity and no external default route. Check both IPv4 and IPv6; a failed internet request or disabled Wi-Fi alone is not evidence of disconnection. Disable host-integration channels such as shared folders and clipboard for the trial. Transfer the pinned ZIP, inert fixture and their hashes via a dedicated read-only disk image, copy them within the guest, then shut down and remove that disk attachment before the trial. Recheck the settings at the final boot and verify the copied hashes inside the guest. Do not run if the VM manager cannot establish these conditions or if the browser requires a trust or sandbox override.

Keep the result tied to the exact host and guest OS builds, archive hash/revision, and observed process architecture. Browser identity, the width receipt and stock sandbox behavior are separate checks. Record an unknown as unverified rather than counting a rendered page alone as a pass. Start a new clean profile for each candidate.

## Stage the test bundles inside the disconnected guest

After the guest and transfer checks above, run the static stager from a verified chvm source checkout in the guest. The ZIP arguments below are placeholder filenames for the already verified files; the stager independently enforces the pinned hashes.

| Trial order | Static staging command | Loopback fixture command |
| --- | --- | --- |
| M108 native control | `python3 scripts/stage-mac-arm-historical-archive.py --arm-m108-control --keep-staged chromium-m108.zip` | `node scripts/fixtures/historical-mac-loopback.mjs arm108` |
| M92 native candidate | `python3 scripts/stage-mac-arm-historical-archive.py --keep-staged chromium-m92.zip` | `node scripts/fixtures/historical-mac-loopback.mjs arm92` |
| M50 Intel candidate | `python3 scripts/stage-mac-arm-historical-archive.py --intel-m50 --keep-staged chromium-m50.zip` | `node scripts/fixtures/historical-mac-loopback.mjs intel50` |

The stager prints `stagedBundle` and preserves that app in a newly created private temporary directory only on success. It does not launch anything. Keep the directory inside the test guest and remove it when done. A static unsigned or seal result is not a pass and is not a reason to override a stock security decision. For the Intel trial, complete the translation check below first. Do not forward the loopback address out of the guest.

The first npm beta can offer only the exact revisions that actually pass. M50, M92 and the control are admission points, not evidence for the intervening milestones; evaluate each additional revision separately. No default catalog change or Chrome Stable claim is implied.

## Check translation before an Intel browser trial

The [inert probe](../scripts/probe-mac-translation.c) reports the architecture it was compiled for and uses [Apple's in-process translation check](https://developer.apple.com/documentation/apple-silicon/about-the-rosetta-translation-environment). The hosted macOS 15 job only attempts its x86_64 control when an existing Rosetta installation receipt is found. It never installs Rosetta or starts Chromium. That receipt check is specific to the hosted job, not a macOS 27 requirement.

[Apple documents built-in Intel translation on macOS 27](https://developer.apple.com/documentation/apple-silicon/about-the-rosetta-translation-environment?changes=_7). An absent installer receipt on macOS 27 is not evidence that translation is unavailable. In the exact offline macOS 27 guest, require the inert ARM64 probe to report `translated: false` and the inert x86_64 probe to report `translated: true` before attempting any Intel browser. Stop if the probe fails or requests a component install or activation. This confirms translation only for that process; it does not establish M50 runtime support.

[Apple says macOS 28 limits Rosetta to certain older games](https://support.apple.com/en-ae/102527). Don't present the Intel path as an option on macOS 28 without separate evidence. [Apple's Intel translation for ARM Linux guests](https://developer.apple.com/documentation/virtualization/running-intel-binaries-in-linux-vms) concerns Linux binaries, not these macOS bundles. An older macOS guest on a newer host is a separate, unverified combination.

## Local fixture (does not launch a browser)

Inside that independently disconnected guest, the [fixture](../scripts/fixtures/historical-mac-loopback.mjs) can serve a local 120px layout check for the `arm108` control, `arm92` or `intel50`. It binds only to loopback and reports the version the page presents. The control accepts either the full M108 version or the [reduced User-Agent](https://www.chromium.org/updates/ua-reduction/) value `108.0.0.0`; neither is independent proof of the exact binary. Keep the reported value unchanged and separately verify the expected executable version `108.0.5306.0` and process architecture. The transport tests use synthetic reports; neither a report nor the loopback bind proves the guest is disconnected, that the intended binary ran, or that a browser sandbox is active. In a later authorized run, keep the GUI test tab visible on M50 (the fixture rejects a `HeadlessChrome` or ambiguous product report) and the M92 browser session alive until a report arrives. M92's [one-shot DOM mode](https://chromium.googlesource.com/chromium/src/+/refs/tags/92.0.4506.0/headless/app/headless_shell.cc) can exit before the asynchronous report.

The hosted [inert macOS test](https://github.com/amirkabiri/chvm/actions/runs/47626236438/job/146008204960) denied local connections but could not apply a nested profile. We did not launch Chromium there. A virtual machine with no network device avoids depending on a second process sandbox; neither candidate has been qualified in that VM yet. Follow [#142](https://github.com/amirkabiri/chvm/issues/142) for progress.
