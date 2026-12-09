# Error reporting and feedback

chvm uses the Sentry Node.js SDK's lightweight client without tracing or automatic instrumentation. Error reporting is off unless `CHVM_ERROR_REPORTING=1` is set in the process environment. chvm still prints errors locally with or without reporting. An enabled process attempts a bounded submission for command errors and observable fatal JavaScript errors. The event contains the chvm version, a generic error label, the operation, and line/column numbers from the bundled CLI when available. It does not include raw errors, arguments, URLs, credentials, personal file paths, browser logs, or profiles. As with other HTTPS requests, the receiver may see the connection's IP address. This is best effort; a forced process termination or network failure can prevent delivery.

For `chvm open`, an observed launch failure is an error. When chvm directly spawns the browser on Windows, an opted-in invocation observes abnormal exits for up to 600 ms after spawn, then detaches normally. A clean exit, profile handoff, or normal stop signal is not a crash report. macOS LaunchServices does not provide the browser process handle, and chvm cannot observe a browser that crashes after chvm exits. No crash dumps, URLs, or browser stderr are collected.

`chvm feedback` is a separate, interactive action. Review your one-line message, then type `send` to submit that exact trimmed text to Sentry and the chvm maintainer. Do not enter credentials or private details. No name, email, attachment, or error is added automatically. Sending feedback does not enable error reporting.

## Maintainers: source maps

Ordinary local builds never upload anything. The release build generates an external map and injects its content-derived debug ID into the single executable before packing. Neither the npm archive nor the GitHub release assets contain the map. The protected main release build reconstructs that map only when enabled and compares the rebuilt executable byte-for-byte to the archive that passed the three-OS verification. A mismatch fails closed before any upload. The publisher keeps using the original sealed archive.

To enable the upload, configure these in GitHub Actions for the existing Sentry project:

- Repository variables: `CHVM_SENTRY_UPLOAD=true`, `SENTRY_ORG` (organization slug), `SENTRY_PROJECT` (project slug).
- Repository secret: `SENTRY_AUTH_TOKEN`, an [organization token with `org:ci` scope](https://docs.sentry.io/api/permissions/#org-scopes). Set the token in Actions settings, not in this repository or in chat.

Only the protected main release job uses that token. Pull requests, rehearsal jobs, and ordinary builds neither need a token nor upload anything. When enabled, upload must succeed before npm publication. Confirm the first upload in Sentry's Source Maps settings before claiming symbolication is verified.
