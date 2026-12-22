# macOS loaded helper identity

Question: can a reviewed native entry point verify the kernel-loaded recorder
before it runs, rather than hash a pathname that Node subsequently reopens?

[Node's spawn interface](https://nodejs.org/api/child_process.html#child_processspawncommand-args-options)
accepts a command path and separate stdio descriptors. Passing a file
descriptor as stdio does not select the executable to load. Verifying the
static signature and digest of the opened file in #447 was useful packaging
evidence, not a guarantee about the image that will run at a later path-based
spawn. Verifying a normal already-running child is too late as an execution
admission check, even if no data was sent to it.

Apple's [spawn path](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/kern/kern_exec.c)
has a suspended-start option. [Code Signing Services](https://developer.apple.com/documentation/security/secCodeCheckValidity)
can dynamically validate a running-code reference, and [guest attributes](https://developer.apple.com/documentation/security/guest-attribute-dictionary-keys)
can identify a child process. This probe asks whether they work together while
an owned child is still suspended and its PID cannot be reused. Both labs are
validly ad-hoc signed; only the exact expected ARM64 code digest should resume.
The mismatch must emit no marker and must be reaped. Neither image handles logs.

This does not solve the trust root: a public npm release still needs an
independently trusted native initial entry point and review of final signing,
notarization, and all package-manager install paths. Launching a mutable
bootstrap beside the JavaScript with ordinary path-based Node spawn would
move the same boundary rather than remove it. A signed, OS-launched native
entry point that contains the store could alternatively eliminate the second
launch entirely, but that has separate delivery and OS support costs. Until a
trust root is qualified, keep the existing Mac sender text-only. No changes to
permissions, real diagnostics, default behavior, or telemetry.

## Why not enable the Node-only store on macOS?

[Node's filesystem API](https://nodejs.org/docs/latest-v22.x/api/fs.html)
handles opened files but takes string-like paths for opening directory
children and publishing a rename. It doesn't expose directory-relative
open and rename or the macOS ACL of an opened file descriptor. A mode check
doesn't rule out an extended ACL; the existing CLI's synthetic macOS
test confirms that a mode-0700 directory can still carry one. Checking a
pathname twice does not tie a subsequent operation to the admitted
directory. The Linux store has a separate mounted-file identity gate; don't
make it portable by interpreting mode bits as the complete Mac policy. A
Node-only backend could be reconsidered if an OS-owned private store with
verified writer authorization and bounded/crash-safe rotation is available.
