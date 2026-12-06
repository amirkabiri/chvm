# Read-only locator comparison
Both candidates implement just the fixture-facing legacy Chromium snapshot
`which <selector> --json` slice. They require an absolute `CHVM_HOME`, read
`installed.json` and resolve the installed executable without running it.
The same Python harness tests the exact published npm CLI and each candidate,
using a fresh fixture directory per case. Linux `--simulate-mac` selects
the macOS layout on real Linux I/O; it does not substitute for native tests.
No browser is launched.

The 13 cases do not prove complete parity. In particular, the candidates
use default JSON object decoding here, not the stricter duplicate-key
decoders measured in the separate parser experiment. Permission checks
are a Unix mode-bit approximation, not an effective-user access check.
Windows device/UNC paths, junctions, case differences, non-UTF paths, and
symlink/permission extremes require separate testing before any migration.
Do not ship these candidate commands or use their results to infer
distribution/startup advantage.
