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

### Controlled follow-up

A second [two-host run](https://github.com/amirkabiri/chvm/actions/runs/48704479399) alternated fresh, one-row and full-ring stores with an inert child that read and validated the same synthetic input but performed no filesystem writes. It completed 36 of 36 measured writes per state per host. These are p95 milliseconds for the whole profiled process and for the flush measured inside it.

| Host | Fresh whole / flush | One-row whole / flush | Full-ring whole / flush | Inert child range |
| --- | ---: | ---: | ---: | ---: |
| macOS 26.7.2 | 8.029 / 0.421 | 4.577 / 0.257 | 7.961 / 0.362 | 5.181–7.479 |
| macOS 27.0.1 | 6.276 / 0.417 | 8.405 / 1.223 | 8.992 / 0.236 | 5.466–6.241 |

The two runs point to different bottlenecks. Flush can be expensive, but it did not dominate this run; startup and scheduling also matter. Do not pool the runs, infer a cause for the flush variance, or treat either synthetic run as a latency guarantee. The next deciding measurement should use installed-shim command pairs across multiple runner allocations, with normal and forced-stall cases reported separately.

## Decision

Keep the native helper isolated for now. Do not remove APFS or descriptor/ACL admission, nonblocking lock, file synchronization, recheck-before-rename, or final feedback confirmation to improve the benchmark. Do not increase the deadline just to get more successful writes.

The current Node exit listener covers direct `process.exit(1)` in update, install, open, and uninstall as well as ordinary returns. Scheduling asynchronous work inside that listener is not a replacement: it can be abandoned as Node exits. Moving writes into command handlers risks missed or duplicate records and changes which result is reported. Moving native disk operations into Node via an addon would make it harder to isolate a stalled syscall from the primary process.

## Next experiment

1. **Find the cost before changing the write path.** Use an unshipped, separately signed build with phase timestamps to distinguish process/pipe startup, home and store admission, slot inspection, and the synchronized write. Print only phase durations from fixtures. Do not enable instrumentation or extra output in the ship candidate. Compare against an equally sized, inert input and include fresh-store, warm-store, and full-slot cases. Keep raw samples separate for 26 and 27, alternating order and reporting completion rate alongside p50 and p95.
2. **Optimize only a measured phase.** If syscall overhead dominates, examine identical descriptor snapshots; preserve all handoff-time rechecks. If cold process startup dominates, a separate prototype may start a per-command helper before the command finishes, accepting at most one bounded record on stdin. It must do no filesystem writes before a complete record, exit on EOF without writing, and leave neither an unbounded background process nor modified primary output. Do not put diagnostic data in arguments or environment variables. Discard this option if preserving direct-exit coverage requires broad lifecycle changes without measurable benefit.
3. **Rehearse from installed bytes.** Recheck macOS 15 zero invocations; macOS 26 and 27 exact package/architecture/signature; one row per tracked successful or failed command; primary output/exit parity on forced stalls; no partial or expired records; no data sent on cancel; text-only when unavailable. Measure clean installed-shim latency and completion rate on both qualified host families before requesting a release.

## A decision gate for the installed command

The release-shaped fixture in #389 first verified a single offline package on
macOS 15.8.3, 26.7.3 and 27.0.1. Its four supported-host allocations completed 42
of 42 normal writes each. Full-ring helper p95 was 7.22 and 11.54 ms on 26, and
5.00 and 12.89 ms on 27. A fresh-store p95 was 15.51 ms on one 27 allocation.
These results neither prove the 10 ms helper target nor isolate added CLI time.
The write and read stall injections did preserve the command result and safe
feedback fallback.

On the exact privately packed bundle, the follow-up test times all installed
CLI exit callbacks, from immediately before their dispatch to after the last
returns. It compares two copies with identical bundle and manifest bytes and
the same npm shim shape; the control lacks only the helper. Balanced four-run
blocks switch between helper-first and control-first, with 60 measured blocks
per allocation and command after warm-ups. A dedicated inherited pipe receives
one timing-only record after the timer stops, so per-invocation tracing does
not write to disk inside the measured interval. Report cached update and failed
open separately. The direct-helper and outer subprocess timings are secondary
context, not things to subtract across independent cohorts or runner images.

**Proposed release decision, not an override of the 10 ms target:** Require no
unexpected failed writes or CLI output/status changes in measured normal cases,
and require the 45 ms write stall configuration to kill the inert child and
leave history unchanged. For customer-visible cost, consider a p95 of at most
20 ms inside enabled exit callbacks and at most 50 ms added wall time per
matched block on each allocation. If one allocation misses, treat the result as
unqualified; do not average it away or claim a platform-wide cap from hosted
samples. These are measurement criteria the maintainer must accept or revise
before activation. Exact protected packaging and same-byte runtime verification
are separate gates. This changes neither the timeout nor native storage behavior.

The balanced run (49040678056) obtained all 120 expected writes in each measured
cohort on three allocations. Exit callback p95 was 7.26–13.24 ms; paired added wall
p95 was 16.74–35.52 ms. A fourth allocation failed before the balanced test:
41 of 42 prerequisite full-ring writes were accepted. Its helper p95 was 22.55 ms.
The original fixture did not retain the failed result classification, so it
cannot identify the cause. The candidate did not meet the demonstrated write
acceptance gate.

The follow-up retains only bounded categories, elapsed time, and counts.
An exact helper invocation with its lock held by the fixture, and again with a
symlink at the private store name, must refuse with exit 4 and leave history
unchanged. The forced bounded timeout must instead report an ETIMEDOUT outcome
with SIGKILL and preserve history. Exit 4 remains a joint storage-or-lock refusal
for unexpected real results: this fixture does not guess which filesystem state
triggered it. No stderr, arguments, paths, or input/output bytes enter the
classification. If an unexpected normal miss reappears, use that result before
considering any optimization; a clean test cannot retroactively classify the old
miss. Do not loosen the deadline or storage admission to improve sample counts.
