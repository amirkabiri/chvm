# Error reporting and feedback

chvm uses the Sentry Node.js SDK's lightweight client without tracing or automatic instrumentation. Error reporting is off unless `CHVM_ERROR_REPORTING=1` is set in the process environment. chvm still prints errors locally with or without reporting. An enabled process attempts a bounded submission for command errors and observable fatal JavaScript errors. The event contains the chvm version, a generic error label, the operation, and line/column numbers from the bundled CLI when available. It does not include raw errors, arguments, URLs, credentials, personal file paths, browser logs, or profiles. As with other HTTPS requests, the receiver may see the connection's IP address. This is best effort; a forced process termination or network failure can prevent delivery. This version skips reports when chvm selects an HTTPS proxy for Sentry. Feedback explains that it cannot send in that setup. Neither feature silently falls back to a direct connection.

For `chvm open`, an observed launch failure is an error. When chvm directly spawns the browser on Windows, an opted-in invocation observes abnormal exits for up to 600 ms after spawn, then detaches normally. A clean exit, profile handoff, or normal stop signal is not a crash report. macOS LaunchServices does not provide the browser process handle, and chvm cannot observe a browser that crashes after chvm exits. No crash dumps, URLs, or browser stderr are collected.

`chvm feedback` is a separate, interactive action. Review your one-line message, then type `send` to submit that exact trimmed text to Sentry and the chvm maintainer. Do not enter credentials or private details. No name, email, attachment, or error is added automatically. Sending feedback does not enable error reporting.

## Maintainers: source maps

Ordinary local builds never upload anything. The release build generates an external map and injects its content-derived debug ID before packing the CLI. The map is not in the npm archive or GitHub release assets. The read-only rehearsal checks that the map and its rebuilt executable match the verified release candidate. If upload is enabled, a separate protected job makes the same check and uploads the matching pair. The npm publisher uses the original tested archive and never rebuilds or repacks it.

To enable uploads for the existing Sentry project:

1. In **GitHub → Settings → Environments**, create `sentry-release`. Under **Deployment branches and tags**, choose **Selected branches and tags** and add `main` as a **branch** rule, without adding any tags.
2. In Sentry, create a dedicated [organization auth token](https://docs.sentry.io/api/auth/) for the release workflow. Its [`org:ci` scope](https://docs.sentry.io/api/permissions/#continuous-integration-ci) covers uploading and [assembling](https://docs.sentry.io/api/releases/assemble-an-artifact-bundle/) the source-map bundle, including association with the release. Do not add personal-token or broader permissions. The SDK's DSN only accepts error reports; it is not an upload credential.
3. Add the token as `SENTRY_AUTH_TOKEN` under **Environment secrets** for `sentry-release` only. Do not set it as an organization or repository secret, commit it, or send it in chat.
4. In **Settings → Secrets and variables → Actions → Variables**, set the **repository variables** `SENTRY_ORG` and `SENTRY_PROJECT` to the Sentry slugs. After the environment is protected and the secret is configured, set `CHVM_SENTRY_UPLOAD` to `true`.

When `CHVM_SENTRY_UPLOAD` is unset or not `true`, the upload job is skipped before it enters the environment; the ordinary release checks still run. When enabled, the restricted job uses the token only for its upload step and a successful upload is required before npm publication. Pull requests and read-only rehearsals do not have the upload secret. Confirm the first paired upload in Sentry's Source Maps settings before claiming symbolication is verified.
