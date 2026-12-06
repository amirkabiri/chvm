# Access to historical Chromium snapshots

**Decision:** Keep the Chromium 76 result as [research evidence](verified-browser-coverage.md#windows-chromium-76-css-fallback-research). Do not put it in the normal catalog. If a testing workflow needs direct access, build an explicit, exact-revision install path first. Neither Chrome Stable branding nor general Windows or Smart TV support follows from the desktop fixture.

## Why not import a catalog?

A one-row `available.json` is not an explicit opt-in. Today both `latest` and `oldest` can resolve that single row, and `open` can install a selected snapshot. The normal updater also expects version labels and can replace the file. The [research descriptor](research/windows-x64-snapshot-evidence.json) is intentionally **not** a chvm manifest or an installation recipe.

The initial native run did not record archive digests. The [pinned Windows rerun](https://github.com/amirkabiri/chvm/actions/runs/47598758153/job/145921859564) verified both official generations, lengths and SHA-256 values and fed those exact bytes through the published chvm 1.8.7 installer before rendering. These are measured checksums, not vendor signatures. The rerun proves only the isolated harness, not a user-facing install path.

## Smallest acceptable pilot

- Accept only one explicit decimal revision, `664998`, on a verified native Windows x64 host. Do not accept `latest`, `oldest`, a version label, another provider, or an architecture fallback. A process reporting x64 alone does not rule out emulation.
- Keep the pilot outside default catalog update, listing, resolution and auto-install. Keep research receipts separate in a disposable test home. Make `open` reject historical selections before auto-install or launch, even when a receipt already exists. The only intended use is controlled local compatibility fixtures with stock protections and disposable profiles, not browsing.
- Fetch the exact first-party object generation through the current proxy-aware transport. Verify length and pinned SHA-256 before extraction; do not fall back to another generation, host or archive. Reuse direct managed staging and receipt validation. Keep explicit numeric lookup and cleanup scoped to the test home.

Before shipping, verify offline that an alias, unsupported host, changed bytes at the same length, bad redirect or failed receipt never falls back to an ordinary install. Show that normal catalog outputs and open behavior are unchanged. Then run the actual pilot path with the pinned bytes on stock Windows x64, require the same local CSS result and positive renderer evidence, and keep any documented support limited to that exact observation. Do not infer broad runtime compatibility from the catalog itself.
