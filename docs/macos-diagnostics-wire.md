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
