# Windows lease helper: same-tar admission checklist

**Status:** Design only for [#375](https://github.com/amirkabiri/chvm/issues/375). It
extends the [native lease release gate](windows-lease-release-gate.md) with the
exact npm touchpoints and ready-to-review cases. No package, execution route,
signing identity, runner policy, or publication change.

## Where the existing gates are

Repository map at `d9f31375aaf8b7cc21fab3e46da5f065ea264881`. The ordinary pack smoke,
the same-run stable candidate, and a PR preview are different inputs.

| Gate | Current caller and behavior | Future candidate checkpoint |
| --- | --- | --- |
| Ordinary packed CLI | [package.json](https://github.com/amirkabiri/chvm/blob/d9f31375aaf8b7cc21fab3e46da5f065ea264881/package.json#L14-L24) maps `test:pack` to [check-packed-cli](https://github.com/amirkabiri/chvm/blob/d9f31375aaf8b7cc21fab3e46da5f065ea264881/scripts/check-packed-cli.mjs#L63-L128). [CLI checks](https://github.com/amirkabiri/chvm/blob/d9f31375aaf8b7cc21fab3e46da5f065ea264881/.github/workflows/cli-checks.yml#L37-L48) builds and self-packs in each OS job. The supplied-tar mode checks SHA-512 and npm's normalized package file list, then offline-installs with scripts disabled into plain and space-containing paths. Its unlisted-member negative already uses inert text. | Keep the no-argument and three-argument ordinary test expectations. Add a separate explicit candidate check before *any* npm inspection/install: validate the raw member set and bytes, then run offline install smoke against that same tar, never on a replacement. |
| Stable preparation | [plan-real-artifact](https://github.com/amirkabiri/chvm/blob/d9f31375aaf8b7cc21fab3e46da5f065ea264881/scripts/release/plan-real-artifact.mjs#L118-L144) prepares version/changelog, then calls [prepareArtifact](https://github.com/amirkabiri/chvm/blob/d9f31375aaf8b7cc21fab3e46da5f065ea264881/scripts/release/npm-artifact.mjs#L30-L61) to build, pack once, hash and smoke. The plan copies those bytes and independently checks the descriptor and tar through [acceptPreparedCandidate](https://github.com/amirkabiri/chvm/blob/d9f31375aaf8b7cc21fab3e46da5f065ea264881/scripts/release/accept-prepared-candidate.mjs#L48-L87). [release-shadow matrix](https://github.com/amirkabiri/chvm/blob/d9f31375aaf8b7cc21fab3e46da5f065ea264881/.github/workflows/release-shadow.yml#L111-L148) downloads one artifact ID and invokes supplied-tar smoke on the same SRI. The independent [matrix rehearsal](https://github.com/amirkabiri/chvm/blob/d9f31375aaf8b7cc21fab3e46da5f065ea264881/.github/workflows/exact-tarball-rehearsal.yml#L33-L88) shares `prepareArtifact` but is not a writer. | Accept a trusted, versioned handoff only in a disabled rehearsal lane; stage the reviewed bytes **after** the clean release build and **before** its one pack. Every consumer rechecks the same descriptor binding and SRI; no matrix rebuild. Stable job topology currently produces a tar on Linux, so it cannot independently prove Windows trust. |
| Stable writer | The [handoff rehearsal](https://github.com/amirkabiri/chvm/blob/d9f31375aaf8b7cc21fab3e46da5f065ea264881/.github/workflows/release.yml#L36-L106) checks the artifact and uses offline publish dry-run. The [protected writer](https://github.com/amirkabiri/chvm/blob/d9f31375aaf8b7cc21fab3e46da5f065ea264881/.github/workflows/release.yml#L195-L258) downloads the same artifact ID, and [staged-release](https://github.com/amirkabiri/chvm/blob/d9f31375aaf8b7cc21fab3e46da5f065ea264881/scripts/release/staged-release.mjs#L22-L51) checks source/version/freshness before strict tar admission. [npm-artifact prepare/publish](https://github.com/amirkabiri/chvm/blob/d9f31375aaf8b7cc21fab3e46da5f065ea264881/scripts/release/npm-artifact.mjs#L87-L124) restores the pretested CLI, rechecks SRI and uses the same tar. The existing optional Mac verifier is a prototype seam; stable callers pass no native handoff. | Unchanged in this phase. A future writer would need the same closed verifier and independently authenticated same-run admission evidence; unchanged SHA alone cannot authorize widening. No extra GitHub release asset, second npm package, or Sentry map payload for the helper. |
| PR preview | [npm-pr-preview](https://github.com/amirkabiri/chvm/blob/d9f31375aaf8b7cc21fab3e46da5f065ea264881/.github/workflows/npm-pr-preview.yml#L105-L161) raw-packs a proposal; its trusted checkout uses [preview.mjs](https://github.com/amirkabiri/chvm/blob/d9f31375aaf8b7cc21fab3e46da5f065ea264881/scripts/npm-preview/preview.mjs#L86-L128) to seal a separate closed, regular-member USTAR contract before [supplied-tar smoke](https://github.com/amirkabiri/chvm/blob/d9f31375aaf8b7cc21fab3e46da5f065ea264881/.github/workflows/npm-pr-preview.yml#L205-L221). | Leave sealed PR preview unchanged and reject either extra member or a purported native handoff from PR data. Do not add signing to a PR, beta-stage, npm-publish, or Sentry job. |

## Define the two member sets before implementing

- **Ordinary** (unchanged): the stable raw set is exactly
  `package/{package.json,README.md,CHANGELOG.md,LICENSE,dist/cli.cjs}`.
  The existing generic smoke accepts other spellings of a license; that
  allowance is not part of the stricter stable or new helper contract.
- **Rehearsal helper candidate**: the same five plus exactly one proposed
  `package/dist/chvm-storage-win32-x64.exe`. All six are unique, literal,
  bounded regular files (no aliases, duplicate names, links, devices, extended
  headers, alternate data-stream names, or sidecars). Compare against the raw
  member inventory, not an npm-normalized listing or a filesystem extraction.
  Keep the existing compressed cap and define per-member plus decompressed
  caps before accepting bytes. Do not assume POSIX execute bits confer trust
  to Windows; record the actual npm archive mode and require a regular member.
  Do not introduce scripts/bins, optional downloads, or other platform helpers.
- External evidence, not a seventh npm member: a closed descriptor schema with
  source commit, approved build/signing workflow identities and immutable
  artifact IDs, release version, fixed `win32/x64` target, protocol version,
  canonical member, signed byte length and SHA-256, and candidate SHA-512 SRI.
  Bind handoff producer/source/run independently of its fields; do not accept
  self-asserted signer, hashes, architecture, or admission mode from archive
  contents, package metadata, npm arguments or persistent user config. Obtain
  the native trust decision separately from the stock Windows consumer.
- Require the exact same helper bytes in (1) trusted stage input after
  signing, (2) fixed entry within the single immutable candidate tar, and
  (3) the offline-installed regular file. Require all simulated swaps or
  omissions to refuse before invocation. This chain does not prove that a
  subsequently opened executable is that object.

## Test now versus test with signer

| No signer or execution needed | Requires independently approved public signer |
| --- | --- |
| Build two inert tar fixtures with the exact ordinary and candidate member sets. Use the candidate fixture only with an explicit verifier-test entrypoint that cannot authorize any production behavior. Prove ordinary smoke, stable acceptor and trusted preview refuse an extra helper even with recomputed SHA-512. | Approve a public code-signing identity, key custody using a hardware-backed or managed signing service, authorized workflow, timestamps, auditable signing and an explicit rotation/revocation policy. A [managed HSM-backed service](https://learn.microsoft.com/en-us/azure/trusted-signing/overview) is a candidate, not an existing account or approval. No key in repo, workspace, tar, or npm job. |
| Make each admission axis fail independently: missing/extra/duplicate/link members or noncanonical names, wrong source or immutable artifact ID, unknown protocol/target, wrong exact length/digest, changed installed copy. Recalculate the outer SRI when testing the inner gates. If useful, use synthetic PE header bytes for envelope/AMD64 negatives; no PE is built or executed. Never accept fixture mode or its descriptor outside the fixture entrypoint. | On stock, patched Windows x64 with a verified **standard-user Node** process, test supported Windows versions and Node 20 floor plus the release Node. Prove normal [Windows Authenticode trust](https://learn.microsoft.com/en-us/windows/win32/api/Wintrust/nf-wintrust-winverifytrust), chain, timestamp and independent approved identity on installed bytes. Check rejection of unsigned, altered, wrong publisher even when OS-trusted, and indeterminate trust without trust-store/revocation overrides. Signing needs protected key hardware/service; consumer needs real AMD64 Windows semantics, not a cross-build alone. |
| Feed a read-only synthetic handoff to the raw validator in CI without helpers, signing jobs, secrets, or writer. Compare ordinary packed CLI behavior and prove candidates never reach npm in this phase. | Independently demonstrate that the verified object stays held through immediate actual helper load with ancestor protections and stock rules; [the trust API can carry a file handle](https://learn.microsoft.com/en-us/windows/win32/api/wintrust/ns-wintrust-wintrust_file_info), which by itself does not prove Windows loads that handle. Bind accepted SHA and native result to the same candidate; never re-sign/rebuild/repack after verification. Other OS jobs only inspect and install. |

## Review boundary

[The stock #471 restart run](https://github.com/amirkabiri/chvm/actions/runs/49165243530/job/151243139516)
at fixture head `714271024f2f8176fda23acb18edfd584061f543` qualifies bounded
inert writes and restart visibility under the held LocalAppData ancestry.
[The exact #453 packed route](https://github.com/amirkabiri/chvm/pull/453#issuecomment-7673841645)
qualifies a standard-user offline install and inert routing. Neither
contains a signed helper in an npm candidate or establishes load identity.

[The fixed-set metadata fixture in #483](https://github.com/amirkabiri/chvm/pull/483)
passed all nine cases on the stock Windows job. It compares already-normalized
rows and does not read a tar or admit an artifact for the publisher.

**Next reviewable patch:** compare the real ordinary archive's member names
against the strict stable set in a read-only rehearsal, without passing a
handoff into any existing pack, preview, or stable writer. Raw member rules and
evidence provenance still need review before any real signing or executable staging. Even a successful
signed rehearsal would not open a browser, write an active install receipt,
enable EAP, or make Windows historical support available.
