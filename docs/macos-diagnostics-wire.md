# macOS diagnostics helper wire contract

This format carries only allowlisted command, outcome, and rounded duration. The native
helper is not in the public package. The draft CLI uses it only if the Apple
Silicon executable is present next to its own bundle; the private rehearsal
provides that executable without touching release or publishing workflows. Protocol v1 is exact ASCII
`1<TAB>command<TAB>outcome<TAB>elapsedMs<LF>`, with no leading zero unless the
duration is zero. At most 16 complete lines and 64 bytes per line, in newest-first
order. Treat any invalid row or unknown version as an unavailable result, not a
partially usable record. No user arguments, paths, errors, timestamps or URLs are
carried in rows. Callers should accept output only from a successful helper exit.
The CLI still separately previews and confirms before transmitting anything.

A future native helper must validate records itself, recheck its owned directories,
and bound all reads before returning them. The JavaScript adapter validates them again.

The candidate store lives in a separate, private `command-diagnostics-macos-v1`
child of the admitted existing browser home. Its 16 fixed slots use file metadata
for age; readers never expose files at least 24 hours old or from the future. A
writer can clear one reserved pending file only while holding the validated lock,
and only if the pending entry is bounded, single-link, and ACL-free in that store.

## Private exact-package rehearsal

The separately reviewed private package combines this helper with the
after-build staging seam. The normal bundle and package remain helper-free
and cannot activate private history. Even when a private package carries the
exact native executable, the default is text-only. Qualification explicitly
enables the process-local `CHVM_PRIVATE_MAC_DIAGNOSTICS_REHEARSAL=1` switch on
supported Apple Silicon macOS 26/27. This is not a public preference or EAP
setting. macOS 15 and missing-helper installs remain text-only even with the
switch.

The native workflow compiles its two C files from freshly exported blobs of the
exact Git tree, checks those blobs against the tracked checkout, and carries
the helper-tree ID with the independent source commit and verified blob hash
through staging and consumption. The offline consumers verify exact tarball
and native signature, then exercise ordinary CLI commands, private file
permissions, approval, omission, cancellation, timeouts and refusal controls.
No live feedback or publish paths are part of this rehearsal.

### Private exit-phase comparison

An async listener cannot be a drop-in finalizer. The tracked command handlers
install a synchronous exit callback, and install, open, update, and uninstall
can call `process.exit(1)` directly after normal error output. Commander and
the reporting wrapper also have explicit exit routes. Node skips
`beforeExit` on explicit exits and does not wait for asynchronous work started
inside an `exit` listener. Moving these routes to one async command-result
boundary would need a separately reviewed CLI lifecycle change, including
signal semantics, completion acknowledgment and child reaping. This fixture
does not monkeypatch process.exit, detach a writer, or take such a dependency.

The exact signed private package adds one **compile-only** parse control. It
validates the normal bounded row on the same subprocess pipes but does not
open or write storage. A test preload selects normal write, parse only, or
in-process control (no subprocess). Same-byte normal consumer, all six
permutations, equal ring metadata sampling outside the stopwatch, two real
command classes. Parse-only minus inline estimates subprocess/pipe/scheduling
overhead; write minus parse-only estimates the extra storage work under this
fixture. These are paired timing distributions, not additive time budgets.
Storage-free controls intentionally commit zero rows. The test verifies actual
slot identity changes for normal writes, including whether a timeout committed
or lost that particular row, without printing any path, PID or record content.
The forced suspended deadline uses an inert sleeping child, then verifies it
was reaped and no record changed. Functional offline approval and privacy
checks run before this separate measurement. The regular compiler build does
not enable the parse-only operation, and the process-local opt-in still applies.
