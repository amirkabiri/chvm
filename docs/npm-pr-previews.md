# npm previews for reviewed PRs

**Use a downloadable preview by default.** It needs no package credentials and does not write to npm.

1. Review an open, non-draft PR that targets `main`. For a fork or another author's PR, use independent approval of the exact current head from a repository reviewer.
2. On GitHub Actions, select **npm PR preview** → **Run workflow** → branch **main**. Enter the PR number, its full lowercase commit SHA, and mode **artifact**. For a same-repository PR you authored, you can repeat the full SHA in **self_reviewed_head** to explicitly acknowledge your review. The workflow verifies that the signed-in dispatcher authored the PR and currently has repository write, maintain, or admin access. This does not override a review requesting changes. A changed head needs a fresh review and dispatch.
3. Wait for the three consumer jobs and the read-only npm rehearsal. On the run summary, download **verified-downloadable-pr-preview**, unzip it, and use a scratch project:
   ```sh
   npm install --no-save --ignore-scripts ./preview.tgz
   npm exec --offline --yes=false -- chvm --version
   ```
   The artifact includes `preview.json` with the reviewed head, workflow commit, run ID and the archive's SHA-512 SRI. For example, compare its `integrity` to `sha512-$(openssl dgst -sha512 -binary preview.tgz | openssl base64 -A)`. Do not use the earlier raw or candidate artifact as a tested preview.

## Optional: stage on npm, then approve with 2FA

One-time setup, after the read-only lane has passed on GitHub:

- In **GitHub Settings → Environments**, create `npm-pr-preview`. Limit deployment branches to the selected branch `main` (not tags), require a trusted reviewer, prevent self-review, and disallow administrator bypass. Use no secrets. Do not enable this lane unless those rules are available.
- On the npm package **chvm**, keep the existing stable trusted publisher untouched. Add a **separate** GitHub Actions trusted publisher: owner `amirkabiri`, repository `chvm`, workflow `npm-pr-preview.yml`, environment `npm-pr-preview`. Allow **stage publish only**, not direct publish or dist-tag mutation. Do not add an npm token.
- Only after verifying both protections, set the GitHub Actions **repository variable** `CHVM_NPM_PREVIEW_STAGE` to `true`. Set it to `false` to disable new submissions. If staging is disabled, `stage` mode explains that in the run summary and still supplies the verified downloadable artifact without attempting an npm submission.

Dispatch **stage** for the reviewed SHA. Even with a same-repository self-review, a separate GitHub environment reviewer must approve the protected job; use the downloadable preview if no separate reviewer is available. The protected job rechecks the open PR head and review and submits the already-tested bytes to npm staging. **It does not publish a package or change a live dist-tag.**

Before approving on npm, check again that the PR remains open, the head and approval still match, and npm's stage details match the run's version/tag and package. For a self-reviewed PR, recheck the recorded exact-head acknowledgment and any subsequent reviews. Wait for npm's scan; inspect the staged tarball and compare SHA-512 with the run summary. Reject a stale or mismatched stage. An npm maintainer then approves interactively with 2FA on npmjs.com or with `npm stage approve <stage-id>`. A change can occur between this manual check and approval; GitHub and npm do not share an atomic transaction.

After npm approval, install the **exact** tag or version (example PR 254 / example SHA):

```sh
npm install --no-save --ignore-scripts chvm@pr-254-g0123456789abcdef0123456789abcdef01234567
npm install --no-save --ignore-scripts chvm@1.12.1-beta.pr254.g0123456789abcdef0123456789abcdef01234567
```

The prerelease prefix `1.12.1` is a fixed identity namespace, not an indication of merge order or stable contents. There is no moving `pr-254` alias, no `latest` mutation, and no Git tag or GitHub release. Different PR heads use different tags so an older approval cannot move a newer head's tag. For the same head, the protected jobs serialize, preflight the public registry, and check available same-workflow history for prior or ambiguous submissions. This is not a durable external ledger. The npm CLI documents an immutable tag on a pending stage, and the API documents a conflict response. The workflow does not assume conflict behavior has been live-tested. If the result is uncertain or history has been removed, inspect pending items using `npm stage list chvm` / `npm stage view <stage-id>` as a maintainer; don't delete history, blindly repeat a stage submission, or force-republish. Use a downloadable artifact when in doubt.

## Direct beta: reconcile a delayed public read

If the direct publisher logs an exact npm acknowledgment but the job later times out, treat the write as **accepted, public verification pending**. Do not rerun the publisher. Keep the acknowledgment (version, tag, and SHA-512), the expected stable `latest` from before the release, and the final `verified-downloadable-pr-preview` archive. The trusted publish job summary and log include the exact receipt, verified artifact ID, and `stableLatestBeforePublish` for this check. The ZIP must be from the successful read-only preview run; compare its GitHub digest before extracting `preview.json` and `preview.tgz` into their own directory.

From the trusted main checkout, run this read-only command with the reviewed values, not values supplied by the public registry:

```sh
node scripts/npm-preview/beta-reconcile.mjs \
  /path/to/verified-preview PR FULL_HEAD SOURCE_COMMIT SOURCE_RUN SHA512_SRI STABLE_LATEST
```

Exit 0 means the immutable tag, exact package metadata and public tarball matched and stable `latest` agrees with the recorded baseline. Exit 2 means a public read is still pending; repeat **only this check** later. Exit 1 means a mismatch, missing evidence or an unavailable service; investigate without publishing again. The checker uses fixed public npm GETs, no credentials, no npm CLI, and does not run the archive.

### If acknowledgment is missing

1. Preserve the failed run and its logs. A timeout, runner cancellation, or missing receipt does not establish that npm rejected the write.
2. Recover the original exact PR head, source workflow commit and run, sealed artifact, SHA-512, and pre-publish stable `latest` from trusted workflow evidence. Use the logged baseline even if the current npm tag differs. If the evidence is missing, stop and investigate; don't invent values or take them from the public version you're trying to verify.
3. Run the same read-only check. A match verifies the package without another write. Pending visibility, an integrity mismatch, or a later stable release moving `latest` is not permission to retry publishing. Check stable release records separately if the baseline has changed; do not substitute the current stable version to make the check pass. Do not move a tag, recreate a marker, or rerun the protected publish job as part of reconciliation.

The direct publisher currently accepts only specifically reviewed source workflow revisions. A successful downloadable preview is not permission to publish it. For a new source revision, review and admit it through a separate change, then verify the exact artifact in the read-only rehearsal before requesting publication. `CHVM_NPM_BETA_ENABLED=false` disables the protected writer for new runs; it cannot undo a write npm accepted.

## Trust boundary

The dispatched workflow and validation scripts are from `main` across all jobs. Fork source is fetched as an exact PR head, checked, and built once on a separate GitHub-hosted runner without secrets, OIDC, persistent Git credentials, or shared caches. Only isolated consumer jobs run the packaged CLI, from the same immutable sealed artifact ID. The protected job never checks out PR code or runs the package, its build, or its lifecycle scripts. It checks its tar members, identity, run, tag, digest and successful rehearsal before using the pinned official npm CLI. Review source changes and dependency changes before dispatch: smoke tests are not a malicious-code detector. Any npm provenance is the standard trusted dispatch workflow attestation; use the sealed descriptor for the reviewed PR head.

References: [GitHub Actions secure use](https://docs.github.com/en/actions/reference/security/secure-use), [repository collaborator permission evidence](https://docs.github.com/en/rest/collaborators/collaborators#get-repository-permissions-for-a-user), [cache access controls](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching#controlling-cache-access-with-cache-mode), [npm trusted publishers](https://docs.npmjs.com/trusted-publishers/), [npm stage CLI](https://docs.npmjs.com/cli/v11/commands/npm-stage/), [npm registry staging API](https://api-docs.npmjs.com/).
