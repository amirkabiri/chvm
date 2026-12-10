# Type safety design for chvm

**Decision:** keep TypeScript, Node and npm for the next delivery milestones. The first source change has merged; no language migration is planned. **Original audit base:** `0b3fcc9ab2222d43ce6426cf507fd2d708fdb1e4`. The measured experiments below are historical; shipped boundaries are listed separately.

## Decision and rationale

Which language and architecture best prevent chvm from confusing a version with a revision, a listed artifact with a verified install, or an artifact target with a host that can run it? The [project roadmap](roadmap.md) treats TypeScript as the delivery baseline. This document tests that choice against the safety properties chvm actually needs; it does not assume the language is settled.

**Why stay:** the checked TypeScript and Rust domain probes caught the closed-dispatch omissions; Go required additional guards. Go matched the tested native file-resolution contract, while the Rust prototype differed in two cases. Both standalone prototypes started faster in a scoped Linux experiment, but that is not an equivalent release comparison or a demonstrated user-facing bottleneck. Keep the current npm delivery and ship narrow boundary improvements first. [The merged `which` refactor](https://github.com/amirkabiri/chvm/pull/91) validates raw selected receipts and preserves selectors, file format, writers and CLI output. It does not change duplicate-member decoding. Reopen the language choice only for an identified safety invariant the current stack cannot enforce reasonably, or a measured startup/distribution budget it cannot meet.

## Findings at the original audit

| Evidence | What to change |
| --- | --- |
| [`tsconfig.json`](../tsconfig.json) already has `strict: true`. [Storage readers](../src/lib/storage.ts) return `JSON.parse` directly as typed catalog/registry values. | Strict mode checks the declared return type, not disk contents. Decode `unknown` into a domain object before resolution. Distinguish absent, invalid, and unsupported persisted state. |
| An exact revision could become a mutable version label in interactive `open` ([#31](https://github.com/amirkabiri/chvm/issues/31), fixed in [#47](https://github.com/amirkabiri/chvm/pull/47)). [Install](../src/commands/install.ts) still has a string plus internal `exactRevision?: boolean`. | Accept a typed selector internally and preserve intent end-to-end. Lock the historical remap regression into the shared contract. Do not change selector precedence at the CLI boundary. |
| [Which](../src/commands/which.ts) dispatches on a free-form provider string. The [platform check](../src/lib/platform-check.ts) is legacy snapshot policy, while [Chrome for Testing](../src/lib/chrome-for-testing.ts) and [Firefox](../src/lib/firefox-mozilla.ts) have separate receipt and target rules. | Decode provider once; make capabilities explicit and reject unsupported combinations before any write. Do not collapse distinct artifact, install, and runtime-host identities into a universal support boolean. |
| Managed providers already inspect unknown JSON and match pinned receipt fields; [#28](https://github.com/amirkabiri/chvm/pull/28) distinguishes an accidentally empty catalog from an intentionally empty one. | Reuse the pattern, not an overgeneralized provider schema. A valid receipt records evidence; it cannot prove the file or host is safe now. Empty, malformed, and unavailable inputs must remain distinct. |

## What shipped after that audit

- [Chromium registry identity checks](https://github.com/amirkabiri/chvm/pull/94) use strict JSON and inspect original member names before resolution. Chromium `which`, `install`, `open`, and `uninstall` use that decoder. Duplicate install keys and duplicate or case-aliased `revision`/`path` fields are rejected; unrelated additive metadata remains allowed. `ls` uses separate read-only parsing and is not evidence of the same decoder contract.
- [Cached catalog validation](https://github.com/amirkabiri/chvm/pull/112) checks the fields used by snapshot resolution while keeping compatible legacy rows and additive fields. [Receipt write recovery](https://github.com/amirkabiri/chvm/pull/103) stages replacement data so a failed write does not erase the previous registry. Neither validation proves the identity of a running browser.
- [Production CI](https://github.com/amirkabiri/chvm/pull/132) enforces unused locals and parameters. That change preserved bundled CLI bytes. The stricter indexing and optional-field counts below were measured on the audit commit, not against current `main`; neither flag is currently required project-wide.

## Measured TypeScript baseline

On the audit commit, installed the frozen lockfile with lifecycle scripts skipped and ran local TypeScript 5.9.3: `node_modules/.bin/tsc -p <config> --noEmit --pretty false <flags>`. Counts are compiler diagnostics, **not** distinct bugs. The test config includes source and tests.

| Flags | Production | Source + tests |
| --- | ---: | ---: |
| As committed | 0 | 0 |
| `--noUncheckedIndexedAccess` | 31 | 45 |
| `--exactOptionalPropertyTypes` | 2 | 3 |
| `--noImplicitReturns --noFallthroughCasesInSwitch` | 0 | 0 |
| All four flags | 33 | 48 |

Unchecked indexing flagged legacy registry lookups and archive listing parsing; exact optional fields flagged proxy option construction and a test fixture. These are useful leads, not proof of incorrect behavior. No compiler flag above diagnoses the unchecked JSON return by itself; boundary validation needs its own tests and enforcement.

## Language-independent design

```text
argv, env, HTTP, disk, archive metadata (untrusted)
  -> source-specific decode and limits
  -> Domain: Selector + ProviderCapability + ArtifactIdentity
  -> catalog resolution + host/operation policy
  -> staged filesystem validation + verified receipt
  -> commit installation / resolve installed executable
  -> explicit serializers for existing CLI and on-disk contracts
```

- **Selector:** closed variants for exact snapshot revision, exact browser build, and snapshot alias/major query. Parse only once using existing CLI rules. Validated newtypes distinguish snapshot revision, Chromium catalog label, provider build identity, and browser-reported version. No conversion from a label to a revision except through an explicit resolution result retaining both.
- **Artifact identity and support:** provider, exact version/revision, artifact OS/arch and canonical variant where applicable; separate observation for host OS release/arch, emulation, executed version, and verification outcome. A version listed in a catalog, a validated descriptor, a verified staged executable, a committed install, and evidence of a live render are different values. Read-only discovery cannot acquire install/uninstall capability.
- **Storage:** decode legacy catalog and registry formats separately; preserve working v1 files and CLI `which --json` schema while changing internal types. Catalog decoders tolerate additive upstream fields but explicitly validate fields used for decisions. Receipt decoders check schema version and required known fields; strict rejection of unknown fields is reserved for closed formats whose compatibility policy requires it. Reject invalid or contradictory entries without overwriting the last valid state. First capture existing behavior with fixtures; intentional stricter behavior requires a migration note. If a new writable store is needed, use a physically separate home, not a subdirectory shared with old clients.
- **Effects and errors:** typed errors distinguish not found, unsupported target, invalid input, identity mismatch, and I/O; translate to current CLI exits/JSON at the edge. Pass a validated install root and proof of the intended artifact into mutation functions. Validation tokens describe what was checked, not filesystem guarantees: containment, symlinks, locks, external changes, integrity, real executable identity, and sandbox behavior still require runtime checks at the operation that relies on them.
- **Enforcement:** no unchecked JSON assertions in domain code, no arbitrary branding from command handlers, no unknown provider fallback, no wildcard branch masking new variants in the core. Domain tests should not require network or browsers; platform/packaged tests exercise real adapters separately.

## Compare the implementations, not just the languages

| Candidate | Compile-time leverage | Remaining checks and cost |
| --- | --- | --- |
| **TypeScript 5.9.3 baseline plus stricter checks** | Discriminated unions with `never` exhaustiveness; private constructors or module-confined brands for parsed values; `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, explicit return types and type-aware linting. | Types are erased, assertions and `any` can bypass the contract, and structurally compatible values can be mistaken without opaque constructors. Keep `unknown` at I/O and guard the escape hatches in CI. Existing npm package and platform tests are reusable. [Narrowing and exhaustiveness](https://www.typescriptlang.org/docs/handbook/2/narrowing.html#exhaustiveness-checking) · [Checked indexing](https://www.typescriptlang.org/tsconfig/noUncheckedIndexedAccess.html) · [Exact optional fields](https://www.typescriptlang.org/tsconfig/exactOptionalPropertyTypes.html) |
| **Go** | Distinct defined types, package-private representations, explicit errors, checked map lookups, and validated constructors. Represent variants with unexported implementation details and enforce switch coverage with a lint or contract test. | Ordinary switch statements do not give Rust-style compiler exhaustiveness. Zero values and nil require deliberate design; decoding into structs does not prove required fields or business constraints, and JSON defaults can be permissive. Verify a pure-Go build or document native dependencies; recreate installer, proxy and npm delivery behavior before considering replacement. [Go specification](https://go.dev/ref/spec#Switch_statements) · [Standard JSON package](https://pkg.go.dev/encoding/json) |
| **Rust** | Enums carrying variant-specific data, exhaustive matches, private newtypes, `Option` and `Result`; ownership can constrain validated-state transitions. Prefer safe Rust in domain code. | Serde deserialization is not business validation; unknown-field policy and `TryFrom` must be intentional. Ownership does not stop another process changing a filesystem path. Requires a fresh native target, dependency and delivery strategy; measure, don't assume cost. [Rust match exhaustiveness](https://doc.rust-lang.org/book/ch06-02-match.html#matches-are-exhaustive) · [Serde container attributes](https://serde.rs/container-attrs.html) |

## Parser parity before domain comparison

[The registry corpus](type-safety-fixtures/registry-parser-parity.json) carries each registry as a **string of JSON bytes**; pass the decoded string directly to each candidate, never through a generic map or a format-and-reparse step. v1 controls are a normal registry and one with an unrelated additive field. Both should resolve the same revision. The read-only candidates must reject duplicate decoded names (even when spelled with an escape), and reject case-only variants of known identity fields, even beside a correctly spelled field. Known fields are exact-case; unrelated additive fields remain accepted. This is a proposed stricter rule tested in this parser probe. It was not the behavior of the pinned 1.8.0 compatibility baseline or the first `which` refactor. The later shipped decoder is described above; its policy is scoped to Chromium registry identity fields. The available catalog and provider receipts retain their own documented compatibility policies.

| Probe | Observed default behavior or planned handling |
| --- | --- |
| V8 `JSON.parse`, directly measured | Both normal controls resolved `1048383`. Repeated catalog label, repeated `revision`, and escape-equivalent repeated `revision` silently selected `1465706`. Case-only `Revision` left the required key missing; a variant alongside the canonical spelling survived as an extra member. A plain parse plus a later duplicate check cannot recover the original members. |
| Go 1.27.4, measured | [The v1 API](https://go.dev/doc/jsonv2-migration) selected the final value for all duplicate cases and accepted both case-variant cases. The explicit [v2 API](https://go.dev/doc/go1.27#encoding-json) rejected all three duplicate cases but did not reject an unmatched case-only field by itself. The checked probe adds ASCII case-collision and required-field checks and passes 7/7. |
| Rust 1.100.1 / Serde JSON 1.0.149, measured | The generic `Value` selected the last member in all three duplicate cases. The checked probe adds a recursive member visitor before map insertion, plus the same requiredness and ASCII case policy. It passes 7/7. [Serde map deserialization](https://docs.rs/serde/latest/src/serde/core/de/impls.rs.html) |

The Node-side probe uses a `jsonc-parser` 3.3.1 property visitor before native parsing and adds the same requiredness/case policy. It passed 7/7 on Node 20.20.2 and 24.22.3. This only establishes a possible boundary in the current stack; it does not add a production dependency. All three probes were run on Linux x64 using the same original seven raw registry strings. The expanded corpus adds two explicit outcomes: a missing selected record is `missing-record`; an empty `revision` remains `required-field-spelling` (this label covers invalid required revision values as well as spelling). The unchecked Node observation is null-safe so it cannot hide the checked result. This narrow comparison does not imply parity for arbitrary malformed shapes or numeric revision validation. None implements full `chvm which`, checks real executable paths, or measures compiler enforcement, startup or distribution yet.

Reproduce from `docs/type-safety-fixtures`:

```sh
(cd node && npm ci --ignore-scripts && node parity.mjs)
(cd go && GOTOOLCHAIN=local GOPROXY=off go run parity.go)
(cd rust && cargo fetch --locked && cargo run --offline --locked)
```

Keep decoder behavior, domain validation and compiler/lint enforcement as separate results in the next experiment.

## Compile-time domain probe

A dependency-free prototype tests a small read-only locator contract, not the installed CLI. It keeps an exact snapshot revision, a dotted catalog label, a managed capability, and a system observation distinct. The positive control constructs a revision through its parser and obtains `snapshot:1465706`. The negative fixtures are compiled as separate consumers of the domain module, and the runner checks both the nonzero compiler exit and the expected diagnostic. The variant probe adds a provider to the domain without adding its dispatcher arm.

| Case | TypeScript 5.9.3 | Go 1.27.4 | Rust 1.100.1 |
| --- | --- | --- | --- |
| Valid typed locator and label | Passes | Passes | Passes |
| Use a catalog label where a revision is required | Compiler rejects | Compiler rejects | Compiler rejects |
| Pass raw, unvalidated input as a revision | Compiler rejects | Compiler rejects | Compiler rejects |
| Pass a system observation to a managed-only operation | Compiler rejects | Compiler rejects | Compiler rejects |
| Construct an opaque revision with the raw field/constructor | Compiler rejects | Compiler rejects | Compiler rejects |
| Add a provider without adding a dispatcher arm | Compiler rejects via `never` | Compiles; test observes the unhandled fallback | Compiler rejects non-exhaustive match |
| Create a zero/default value without validation | Compiler rejects `undefined` under strict mode | Compiles; locator guard rejects zero revision and zero capability independently | Compiler rejects unavailable `Default` |

Run the [shared probe](type-safety-fixtures/domain-probe/run.py) with Python 3 and Node 24.22.3, TypeScript 5.9.3, Go 1.27.4, and Rust 1.100.1 on PATH, or set `TSC`, `GO`, and `RUSTC` to the local executables:

```sh
python3 docs/type-safety-fixtures/domain-probe/run.py
```

Observed on Linux x64. TypeScript and Rust enforce closed dispatch in these particular implementations; Go's typed boundary rejects the common accidental mistakes, but the enum-like switch and zero-constructible values need separate runtime or coverage controls. TypeScript's result assumes ordinary typed calls: an unchecked assertion, `any`, or a JavaScript caller can bypass it. Rust's result applies to the private-field, safe-code API as written. Go's guard is intentional, not proof that all possible future callers are guarded. This does not measure v1 CLI serialization, actual registry-to-filesystem resolution, startup or native distribution. The separate locator corpus below tests command behavior; native performance and equivalent packaged cross-platform comparisons are still pending.

### Published CLI locator baseline

The [13 original shared fixture cases](type-safety-fixtures/locator/cases.json) freeze the exact-selector compatibility surface for the Chromium snapshot provider. Inputs encode temporary-home-relative paths, a missing or malformed raw registry, catalog remap state, and a successful label/revision pair or normalized failure class. The baseline adapter materializes fixtures in a disposable home, runs the real npm-bundled `which --json` entry point from a different working directory, compares the complete v1 JSON and exit status, and checks that files and selected state directories are not changed. It tests path lookup with placeholder files, not browser launch or executable authenticity.

A local rehearsal passed 13/13 with the verified `chvm@1.8.0` archive on Linux x64 using **simulated macOS dispatch on the Linux filesystem**. [The native baseline matrix](https://github.com/amirkabiri/chvm/actions/runs/47578930460) then passed all 13 cases on macOS 15 ARM64 and Windows Server 2025 x64, using the same published tarball after checking its pinned SHA-512. These runs established the baseline for the existing npm implementation.

### Native candidate comparison

[The comparison matrix](https://github.com/amirkabiri/chvm/actions/runs/47584730694) ran the same fixture harness against the SHA-512-verified npm CLI and both read-only prototypes at source commit `817cf58fe6aeaa85d575b3e9ab1c2862c8e25dee`.

| Native host | npm CLI 1.8.0 | Go 1.27.4 | Rust 1.100.1 |
| --- | ---: | ---: | ---: |
| macOS 15 ARM64 | 13/13 | 13/13 | 13/13 |
| Windows Server 2025 x64 | 13/13 | 13/13 | 13/13 |

All three matched this tested v1 output and error surface. The harness checked fixture file contents and the absence of new `profiles` and `tmp` state directories; it did not check every directory/metadata operation or prove network hermeticity.

[The follow-up matrix](https://github.com/amirkabiri/chvm/actions/runs/47585550184) added one native case per host (source commit `bfeaee6fb93b22aed85032a859ccf3898ee948d6`). The issued CLI and Go matched **14/14** on each host. Rust matched **13/14** on each: it rejected the Windows receipt with an alternate case spelling on a verified case-insensitive fixture directory, and the macOS receipt with an internal parent segment that resolves within the installs directory. These expected differences were asserted by the harness, not counted as parity. Rust's stricter behavior is a property of the prototype, not a requirement of the language. Windows namespaces, junctions, ACLs and case-sensitive directories remain outside the claim. Both candidates use ordinary object decoding for this legacy-compatibility lane; the separate stricter duplicate-key parser results do not automatically apply. In particular, a future registry decoder must preserve the accepted legacy numeric label and must document any decision to reject an unrelated invalid entry that today's locator ignores.

### Warm process-start probe

The [benchmark harness](type-safety-fixtures/locator/benchmark.py) runs new processes against one successful numeric-revision fixture, using simulated macOS dispatch on Linux x64. Each timed sample returns the same complete v1 JSON result. A four-arm run used 24 warmups and 120 timed samples per implementation in a fixed-seed, balanced order. Time starts before subprocess launch and ends after captured output and process exit. This includes lookup and output, **not** cold startup, a native performance benchmark, or a measure of just parsing.

| Input and build mode | Median (ms) | p95 (ms) | Size of timed input |
| --- | ---: | ---: | ---: |
| npm chvm 1.8.0 JS bundle on Node 24.22.3, plus simulation preload | 140.128 | 196.680 | 667,474 bytes of JS, excluding Node |
| Narrow TypeScript control on the same Node and preload, pinned esbuild 0.27.1 | 75.930 | 103.567 | 3,847 bytes of JS, excluding Node |
| Go 1.27.4 locator-only build, default optimization, unstripped | 2.544 | 3.832 | 4,370,631-byte ELF |
| Rust 1.100.1 locator-only dev build, unstripped | 1.738 | 3.248 | 6,919,832-byte ELF |

The verified npm archive was 215,152 bytes; the standalone Node executable on that machine was 126,951,512 bytes. These are raw input sizes, not equivalent distribution sizes. The narrow TypeScript control at research commit `af86863e1ec7b8d9471c82d1f995466b43cfe168` uses the locator, platform, and storage source unchanged from the 1.8.0 tag. It matched all 14 cases with simulated macOS dispatch on Linux and [all 14 per native host](https://github.com/amirkabiri/chvm/actions/runs/47586981612) on macOS ARM64 and Windows x64. Those native runs established behavior, not startup time. Check out the indicated research commit to reproduce the original TypeScript input; later refactors can change the relative imports' contents and compiled size. The JavaScript entries differ in command scope, and the two native binaries have different build modes. Those factors are not isolated. A rewrite still needs a user-facing startup target, comparable release builds, cold and warm measurements on native hosts, and a distribution control such as Node SEA.

See the [TypeScript control instructions](type-safety-fixtures/locator/ts/README.md) for the build and four-arm reproduction.

## Decision experiment and roadmap

1. **Baseline and shared contract.** Freeze public CLI exit/stdout/JSON examples and v1 receipt/catalog fixtures. Use neutral data under one fixture directory so all three implementations receive identical JSON bytes and expected normalized outputs. Include missing registry vs invalid registry; absent vs null; unknown and additional fields according to source policy; non-positive/out-of-range revision; stale label mapping; wrong provider/target; forged or mismatched evidence; discovery without install; and one intentional variant-addition check. Use only local synthetic files and fixtures, without touching a real user home.
2. **Implement one vertical slice in each candidate.** Parse exact selector and legacy registry, resolve installed identity for `which`, and return outcome code plus unchanged v1 JSON on success. Use a temporary home; file access is injected and network is absent. Build compile-fail cases for revision-as-label, unvalidated-data-as-domain, and invalid capability/state transition. Add a provider variant and record whether the **compiler**, **lint**, or **tests** caught the missing handler. A failing compile fixture must fail for the expected reason, not merely default to nonzero. Include positive controls; expect Go to need a noncompiler coverage check for the variant case.
3. **Review before deciding.** Record pinned toolchains, commands, corpus pass counts, safety escape hatches, dependencies, review effort and package/distribution implications. Benchmark process-spawn-to-output for `--version` and offline `which` on warm and fresh runs on Linux, macOS and Windows, with the same fixture/data and executable installation path. Report median/p95 and installed package size; keep distribution and compile-time guarantees separate. No empty benchmark cells may be interpreted as wins. A candidate failing a correctness fixture or compatibility gate is ineligible; choose a rewrite only if it removes a demonstrated maintenance/safety gap that cannot be reasonably prevented in the existing stack, or meets a measured distribution requirement the current stack cannot meet. If distribution is the main reason, include Node SEA as a no-rewrite control. Review the harness and design independently before a final ADR.
4. **Ship the smallest reversible improvement.** Land legacy registry decoding plus selector preservation independently of any rewrite. Add tests for existing compatibility and intended stricter failures. Enable extra flags in scoped code first; expand only after diagnostics are fixed without broad casts or blanket suppressions. Expand to receipt/capability modeling after the first slice; add no new storage writer until rollback and mixed-version rules are verified. A migration, if selected, starts with read-only shadow comparison, then uses independent state and reversible opt-in before changing the npm default.

**Success:** every shared corpus case passes; invalid domain transitions fail at their documented enforcement layer; old clients and the packed npm CLI preserve accepted behavior; neither the type checker nor a published catalog row is used to claim native runtime support. The parser and domain compiler probes, bounded native locator comparison and Linux warm-start probe have run. Two native Rust differences are documented. Broader filesystem parity, native startup, and comparable distribution measurements remain open.
