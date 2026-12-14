# Candidate macOS helper release handoff

No release workflow builds or admits a macOS helper yet. The validator checks
the source, target, and native bytes before packaging, not Sentry, provenance,
or code-signing trust. Without a trusted handoff, an archive containing the helper
is still rejected. The
SHA-256 must come from the expected native build's same-run output, not from a
field in the downloaded artifact alone.

- Require the generic Mach-O ARM64 subtype (`CPU_SUBTYPE_ARM64_ALL`), not a
  capability-specific subtype. See [Apple’s Mach constants](https://github.com/apple-oss-distributions/xnu/blob/main/osfmk/mach/machine.h).
- Build on unprivileged Apple Silicon from the exact candidate checkout. Use a
  pinned workflow without publisher credentials. Validate the architecture and
  ad-hoc signature, compute SHA-256, and attest only the known target name.
- Assemble once on the existing Linux staging path before tarball sealing.
  Require the known executable mode and the checked member when the stable
  release enables macOS history. Keep ordinary previews unaffected while the
  helper is unavailable. Never let a protected consumer rebuild/install it.
- Let the two macOS package smoke tests verify the installed hash, executable
  mode and strict signature and exercise feedback. Keep the existing same-run
  source/integrity checks and offline npm rehearsal. The archive hash, not a
  post hoc reconstructed binary, controls the one publication.
- Keep Sentry source-map rebuild limited to the CLI bundle and matched to the
  same sealed bytes. In early dry runs, verify all archive readers still reject
  duplicates, unrecognized members, and an absent required helper.

## Read-only prepack rehearsal

The draft seam accepts the native helper only when explicitly called with an
independent build-job source and SHA-256, and a private staging manifest that
contains exactly the fixed helper member in addition to the ordinary file list.
It reads bounded bytes and verifies the Mach-O envelope before the build, then
places those same bytes at the fixed path **after** the build cleans dist.
The regular no-helper build and package verifier still reject unexpected files.

A separate read-only workflow builds an inert, ad-hoc-signed ARM64 executable
from the exact test checkout. It proves the actual prepack/build/install entry
point, versioned manifest, candidate integrity and signer check against the
same immutable tarball. The rehearsal refuses missing artifacts, mismatched
source or SHA-256, missing manifest admission and a substituted helper even if
an attacker recomputes the tarball integrity. Ad-hoc signing here is a native
execution check, not publisher identity. The executable cannot record history.

No protected writer, attribution or distribution path accepts this package.
The normal release artifact still contains no helper. A future reviewed product
release must use the real helper from the candidate checkout and carry the
same-run identity through the protected handoff and exact native runtime checks
before considering any user-facing enablement.
