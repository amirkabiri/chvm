# Private update completion proof

Tracks #388 and #252. No public activation, feedback transport, retention,
protected workflows, release preparation or publishing changed. With the
normal manifest, helper-absent package, older macOS, or when opt-in is unset,
update follows the original command path.

The draft probes one typed completion only: cached/refresh success or the
existing logged failure, before leaving `update`. The private callback records
bounded outcome and duration, and joins the same native one-shot writer before
returning or preserving the explicit exit. It does not patch process.exit,
capture other commands or add a background worker. Joined async I/O still
adds wall time until the child closes. The 45 ms deadline requests SIGKILL,
not a guarantee against a kernel-stalled process; there is no fallback
that leaves the child running. For the interval when a child is owned, the
prototype kills and reaps it before restoring a default SIGINT or SIGTERM.
If a signal listener already exists, it skips optional history rather than
alter that listener. A parent's uncatchable signal is outside this proof.

Exact npm install fixtures prove output/exit parity on a cached success and
mocked refresh failure, an inert hung child, and terminal interruptions. They
check admitted local slot contents without transmitting anything and confirm
old macOS never attempts the helper. This first test proves the completion
seam, not improved performance on every Mac or the safety of broad rollout.
