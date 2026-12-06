# Access to historical Chromium snapshots

**Opt-in research pilot.** These commands require a chvm build that lists `research` in its help. Published chvm 1.8.7 does not include them. The only accepted snapshot is Chromium revision `664998` (reported version `76.0.3809.0`). It is not Chrome Stable and stays out of the default catalog.

## Install and locate on native Windows x64

Use a native Windows x64 host with x64 Node.js and stock `C:\Windows`. Both commands must successfully query the local [`Win32_Processor.Architecture`](https://learn.microsoft.com/en-us/windows/win32/cimwin32prov/win32-processor#properties) and see x64 (value `9`). If the check fails or the host uses ARM64 emulation, stop; don't try to bypass it.

1. Create a new, empty scratch directory you control. Use a direct, absolute path with a drive letter, not a junction, symlink or network path. It must be separate from both `CHVM_HOME` (if set) and the default `%USERPROFILE%\.chvm`: neither inside nor a parent of either. Don't change `CHVM_HOME` for the pilot.
2. In PowerShell, substitute your scratch path and run:

   ```powershell
   $research = 'C:\path\to\your empty research directory'
   chvm research install 664998 --directory "$research" --local-test-only
   # Run after install succeeds:
   chvm research which 664998 --directory "$research"
   ```

Both commands print the exact executable path on success; neither launches it. Use the same directory for `research which`. The installer fetches only the pinned first-party object and checks its byte length and SHA-256 before extraction. If it fails, don't retry with a different generation or mirror. There is no research launch command. Don't import a custom catalog or use `chvm open`, version labels, `latest`, or `oldest` for this pilot.

If you run your own test, use only trusted local fixtures with a fresh disposable browser profile and stock security settings. Never visit public sites, sign in, or use this old build for everyday browsing. Keep the browser sandbox and OS protections enabled. When finished, close tests you started and remove only the scratch directory you created, after checking it contains no files you need.

## What the evidence covers

- The [actual packed pilot runtime check](https://github.com/amirkabiri/chvm/actions/runs/47601197273/job/145929561125) ran on stock hosted Windows x64. It verified the exact normal pilot install, isolated lookup, Chromium 76.0.3809.0 with the 100px local CSS fallback, and one restricted same-image renderer. The pinned M108 control rendered 140px first.
- The [stock Windows x64 install check](https://github.com/amirkabiri/chvm/actions/runs/47600924952/job/145928727033) tested packed CLI install and lookup, including rejection of ordinary storage. It did not launch the browser.
- The [pinned Windows rendering rerun](https://github.com/amirkabiri/chvm/actions/runs/47598758153/job/145921859564) used a separate harness with published chvm 1.8.7. It verified the official archive generations, byte lengths and SHA-256 digests, then reproduced the [local CSS fallback](verified-browser-coverage.md#windows-chromium-76-css-fallback-research). The [research descriptor](research/windows-x64-snapshot-evidence.json) records those measurements; it is not a chvm manifest, installation recipe, or a vendor signature.

These results do not establish general Windows support, device or Smart TV parity, host-wide network isolation, or complete sandbox coverage.
