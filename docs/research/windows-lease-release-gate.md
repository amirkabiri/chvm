# Windows historical install-only: native lease release gate

**Decision:** Keep [#399](https://github.com/amirkabiri/chvm/pull/399) unpublished.
Use one fixed Windows x64 lease helper, bundled with the exact npm tar, only
after native identity and public signing are proven. Keep ordinary storage,
Windows EAP and the browser launcher unchanged. The first candidate covers
one reviewed archive and only explicit install, lookup and removal.

## What passed, and what did not

- [#448](https://github.com/amirkabiri/chvm/pull/448#issuecomment-7673496126)
  refused the stock SYSTEM-owned profile root. [#452](https://github.com/amirkabiri/chvm/pull/452#issuecomment-7673575811)
  admitted the verified standard user's **OS-resolved LocalAppData**, held
  its local NTFS ancestry, and qualified separate inert sibling identities.
  Do not substitute the raw profile path or arbitrary `CHVM_HOME`.
- [#453](https://github.com/amirkabiri/chvm/pull/453#issuecomment-7673841645)
  passed at checkout `b30c661f59ded39fc4fa3d3117724ab4ae931233`. A test-only
  adapter ran the same-run hashed npm tar's offline-installed bin as a verified
  standard user. It preserved the warmed ordinary receipt, catalog, lock
  sentinel and marker. With both roots held, it installed and removed only
  a plain-text ZIP fixture and refused launch before dispatch. There was no
  browser, genuine Windows preview receipt, production dispatch or signing.
- Holding those two root directories is **not** evidence that the packed
  CLI's path-based writes to every descendant are confined. The fixture
  used a cooperating synthetic filesystem. Do not turn its external adapter
  into the production writer or pass a prechecked writable path to Node.

At [`d2b82564`](https://github.com/amirkabiri/chvm/blob/d2b8256417d660f21b674de1edd3ae0d3d0a69be/package.json),
the ordinary package file list has the CLI and documentation, no Windows
lease helper. The [existing release handoff](https://github.com/amirkabiri/chvm/blob/d2b8256417d660f21b674de1edd3ae0d3d0a69be/scripts/release/npm-artifact.mjs)
checks staged package bytes and registry integrity; it is not native signing
or authorization to widen the package.

## Distribution and trust

| Option | Review |
|---|---|
| One exact helper member in the same sealed npm tar | **Choose.** A single package version binds CLI, protocol, helper and expected bytes. No optional registry dependency, postinstall fetch, global helper search, background update or runtime build. Other platforms never load the member. |
| Separate Windows npm package or on-demand helper | Defer. It creates an independent trust/publishing path and a compatibility/selection problem, with no benefit for the one-archive pilot. |
| Unsigned fixture, editable PowerShell, ad-hoc/local signer | Reject for this pilot. An integrity match is not a public signer. Do not change execution policy, install a certificate, grant elevation or silently downgrade scope. |

Keep three different assertions separate:

1. **Bytes and build provenance.** Build from one reviewed source checkout
   in an unprivileged Windows job. Bind exact source/workflow, target AMD64,
   protocol version, expected member name and signed-helper digest to the
   staged handoff. Attest the final signed bytes, seal one archive and verify
   those same bytes in a clean consumer. [GitHub attestations](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations)
   and [npm provenance](https://docs.npmjs.com/generating-provenance-statements/)
   describe build/package origin; neither is Windows executable trust.
2. **Public executable trust.** Require an explicitly approved, publicly
   trusted Windows code-signing identity with a verified Authenticode signing
   chain and timestamp. Approve the actual publisher key identity and its
   rotation policy separately, rather than trusting a name string, a public
   key supplied by an artifact, any trusted signer or automatic first use.
   Verify the final signed member on stock Windows with the normal
   [Authenticode policy](https://learn.microsoft.com/windows/win32/seccrypto/using-signtool-to-sign-a-file).
   Keep signing out of untrusted PR jobs and separate from npm write access.
   No Windows signer, certificate enrollment or new trust configuration is
   established by this review. [Apple notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)
   is a distinct macOS process; it does not sign or authorize the Windows PE.
3. **Same object at use.** The trusted CLI chooses only a fixed installed member.
   Before executing it, require the exact sealed size/digest, expected
   publisher/valid Windows trust, and direct object identity. Use the stock
   trust verifier on the held file where supported
   ([`WINTRUST_FILE_INFO`](https://learn.microsoft.com/windows/win32/api/wintrust/ns-wintrust-wintrust_file_info)).
   Demonstrate that the verified identity and bytes are the ones loaded
   immediately afterward while the member and its ancestry remain protected.
   A path-only signature result, a self-reported hash, or a verifier run after
   launching the helper is insufficient. No prompts, alternate executables,
   trust-store changes, or revocation bypass. Unknown trust or a blocked stock
   check leaves the Windows preview unavailable; ordinary commands still
   work. This design assumes the installed CLI itself is trusted, not that
   same-user code or a compromised machine can be contained by these checks.

## Production boundary

Use the exact standard-user identity and known-folder admission from #452.
Bind the private namespace to that admission and leave custom homes off
until their topology is separately qualified. Keep the lease for the whole
operation, including commit or cleanup. The helper owns a versioned narrow
protocol for fixed provider/target identities and relative object operations.
The network layer may deliver the reviewed archive bytes; it must not pick a
destination. Reject unknown paths and authority before acquisition.

- Install into a newly prepared private stage under the held namespace.
  Validate the reviewed archive/entry identities and bounds. Keep opened
  identities through extraction, staging, promotion and the receipt commit;
  no path-only extraction, shared registry update or cross-root move. Native
  [relative opens](https://learn.microsoft.com/windows/win32/api/winternl/nf-winternl-ntcreatefile)
  support an existing directory handle, but every write/rename still needs
  its own confined implementation and proof.
- Use a private, separately scoped lock and transaction. Do not report an
  install until the exact admitted files and receipt are both committed.
  Termination, incomplete writes, failed promotion or receipt validation
  must leave no false installed state and allow safe cleanup/retry.
- Lookup must read only the matching private identity tuple (provider,
  architecture, version, revision, archive identity), and does not promise
  that later external use of a printed path retains this lease.
  Removal checks the same tuple and uses scoped held operations, not an
  arbitrary recursive path deletion. Keep preview launch refused and never
  import state or receipts from an older client's ordinary home.

## Smallest patch to advance

First propose a disabled, fixed-member handoff contract and one **inert
transaction** carried end to end by the real native child under a verified
standard token. Verify exact installed helper bytes, then install one inert
artifact, commit a private record, look it up and remove it through the same
lease. Include refusal of absent/unsigned, changed or wrong-signer helpers,
unsafe identity, another user's access and interrupted/duplicate operations.
Prove the ordinary registry and warmed storage stay byte-identical and the
package's default path invokes no helper. Do not repeat #453's external
routing test without moving actual ownership of managed writes.

A publicly approved signer and its independent stock Windows trust check
are prerequisites to admitting any helper for public use. Only after the
contract, signed handoff and complete write scheme pass should a separate
review wire one exact reviewed archive. Keep install-only and EAP independently
gated; no publish or protected release changes from this document.
