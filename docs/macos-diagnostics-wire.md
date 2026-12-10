# macOS diagnostics helper wire contract

This format carries only allowlisted command, outcome, and rounded duration. The native
helper is not included or called by this change. Protocol v1 is exact ASCII
`1<TAB>command<TAB>outcome<TAB>elapsedMs<LF>`, with no leading zero unless the
duration is zero. At most 16 complete lines and 64 bytes per line, in newest-first
order. Treat any invalid row or unknown version as an unavailable result, not a
partially usable record. No user arguments, paths, errors, timestamps or URLs are
carried in rows. Callers should accept output only from a successful helper exit.
The CLI still separately previews and confirms before transmitting anything.

A future native helper must validate records itself, recheck its owned directories,
and bound all reads before returning them. The JavaScript adapter validates them again.
