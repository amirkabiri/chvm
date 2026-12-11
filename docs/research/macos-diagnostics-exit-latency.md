# macOS command history: keeping the CLI exit responsive

**Status:** research, not a shipping gate override. Tracks #252. Keep macOS feedback text-only in the public package until the storage, performance, and exact-release gates agree.

## What we measured

The sealed-package fixtures on macOS 26 and 27 saw direct native-call p95 of 13.12/16.12 ms and 14.06/6.85 ms on different runs. That does not establish 10 ms on either OS. Runner scheduling made paired whole-command p95 noisy; subtracting whole-command p95s does not estimate the cost of one helper call. On a forced stall, the 45 ms writer and 125 ms interactive reader both timed out without changing CLI output or attaching unapproved records. That is a useful failure test, not a guarantee that kernel I/O or process startup always finishes by those deadlines.

- [Baseline fixture](https://github.com/amirkabiri/chvm/actions/runs/48628912306)
- [Stalled-helper fixture](https://github.com/amirkabiri/chvm/actions/runs/48694690155)

### Where the write time went

A separate local-fixture binary timed four phases without printing inputs or paths. Each job also checked normal rotation, expiry and rejection behavior. These are individual phase p95s from 32 successful full-ring writes per host, not additive percentiles or installed-shim timings.

| Host | Admit and lock | Select and stage | `fsync` | Recheck and rename |
| --- | ---: | ---: | ---: | ---: |
| [macOS 26.7.2](https://github.com/amirkabiri/chvm/actions/runs/48696756431/job/149685804176) | 0.425 ms | 0.351 ms | 23.187 ms | 0.602 ms |
| [macOS 27.0.1](https://github.com/amirkabiri/chvm/actions/runs/48696756431/job/149685804654) | 0.489 ms | 0.434 ms | 15.242 ms | 2.193 ms |

In this fixture the flush alone exceeded the proposed 10 ms budget on both hosts. Starting the helper earlier would not remove this part of the exit wait: a complete, accurate outcome record is not available until the command finishes. Do not parallelize away or remove durability checks. These short hosted samples are a direction signal, not a claim about user hardware, cold start or failure rates.

## Decision

Keep the native helper isolated for now. Do not remove APFS or descriptor/ACL admission, nonblocking lock, file synchronization, recheck-before-rename, or final feedback confirmation to improve the benchmark. Do not increase the deadline just to get more successful writes.

The current Node exit listener covers direct `process.exit(1)` in update, install, open, and uninstall as well as ordinary returns. Scheduling asynchronous work inside that listener is not a replacement: it can be abandoned as Node exits. Moving writes into command handlers risks missed or duplicate records and changes which result is reported. Moving native disk operations into Node via an addon would make it harder to isolate a stalled syscall from the primary process.

## Next experiment

1. **Find the cost before changing the write path.** Use an unshipped, separately signed build with phase timestamps to distinguish process/pipe startup, home and store admission, slot inspection, and the synchronized write. Print only phase durations from fixtures. Do not enable instrumentation or extra output in the ship candidate. Compare against an equally sized, inert input and include fresh-store, warm-store, and full-slot cases. Keep raw samples separate for 26 and 27, alternating order and reporting completion rate alongside p50 and p95.
2. **Optimize only a measured phase.** If syscall overhead dominates, examine identical descriptor snapshots; preserve all handoff-time rechecks. If cold process startup dominates, a separate prototype may start a per-command helper before the command finishes, accepting at most one bounded record on stdin. It must do no filesystem writes before a complete record, exit on EOF without writing, and leave neither an unbounded background process nor modified primary output. Do not put diagnostic data in arguments or environment variables. Discard this option if preserving direct-exit coverage requires broad lifecycle changes without measurable benefit.
3. **Rehearse from installed bytes.** Recheck macOS 15 zero invocations; macOS 26 and 27 exact package/architecture/signature; one row per tracked successful or failed command; primary output/exit parity on forced stalls; no partial or expired records; no data sent on cancel; text-only when unavailable. Measure clean installed-shim latency and completion rate on both qualified host families before requesting a release.
