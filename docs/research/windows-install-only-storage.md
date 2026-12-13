# Windows install-only namespace fixture

[#399](https://github.com/amirkabiri/chvm/pull/399) is a draft for one
historical snapshot. An extra marker in the ordinary receipt does not protect a
shared home: published chvm 1.19.1 does not interpret that marker. Do not merge
or publish that architecture.

**Proposed boundary.** A future explicitly enabled Windows install-only preview
would keep receipts, install directories, temporary extraction, and lock in a
separate root adjacent to, never under, the ordinary home. No preview
receipt or executable belongs in the ordinary registry/tree, and no legacy
state is imported or rewritten. The preview root must have a stable identity
bound to that ordinary configuration; offer no arbitrary second-root override
until topology can be verified. The ordinary route and catalog remain
unmodified. Reject ambiguous inputs rather than choosing an arbitrary root
when both namespaces contain the same numeric label. Route an exact preview
selector to its own receipt for lookup/removal, and refuse managed preview
launch before selecting a binary or downloading anything. Failure to admit
the preview root must not impair ordinary commands.

**Test in this draft.** The Windows fixture uses integrity-pinned public
1.19.1 and a separate package built from the tested checkout, installed
offline with npm. The real shims receive two fresh sibling homes. Fixtures
are plain-text marker files, not programs. The same full version label has
different synthetic revisions in the two namespaces. Both packages on the
ordinary route must refuse the preview revision for lookup, launch and
uninstall. The test-only adapter permits only lookup and uninstall in the
preview root. It verifies exact paths, refusal before dispatch for its launch
route, and byte-unchanged ordinary receipt and fixture after preview removal.
It also refuses equal, nested and junction-aliased roots before choosing that
route. No historical browser package is downloaded or launched.

**Gates before implementing the actual route.** The test adapter chooses its
own disposable directories; this is not evidence that any production
home/lock path is safe. Verify user-owned local-volume admission and NTFS
reparse/alias behavior across the complete paths, prevent concurrent
replacement of verified roots, scope state and locks separately and reject
foreign paths. Repeat the matrix using actual new CLI command dispatch,
not this adapter. Include two installations with matching selectors,
missing/corrupt preview state, lock contention, preview off, old binaries
running alongside new ones and command-visible refusal without download or
spawn. Do not claim this protects an older client deliberately pointed
directly at preview data; that is not a supported downgrade path. A separate
managed launch decision and normal protection tests belong to
[#375](https://github.com/amirkabiri/chvm/issues/375).
