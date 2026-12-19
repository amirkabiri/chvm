# Windows M70 managed launch readiness (unbound)

This source retains the standard-user LocalAppData admission, share-none
provider lease, exact first ready receipt, and all 74 verified archive members
in one lifetime. Retired, disputed, incomplete and second-slot cases are
refused. It exposes only the held compiled root-level chrome.exe object, not
a supplied path, and can reserve one fresh same-volume, protected profile.
The optional image witness compares the OS-provided object to this already
held identity and remeasures the reviewed member size and SHA-256. This is
readiness and object binding, not proof that any process loaded or can run it.

No process creation/resume, CLI parser change, archive execution, signing or
distribution in this patch. Ordinary install and lookup remain the only
native verbs. This code does not implement an active-use state transition.

## Gates before any runtime implementation

1. Authenticate the *signed helper itself* and the exact sealed npm member
   before loading it. No arbitrary helper path, fallback, unsafe DLL search,
   alternate trust store, or self-report substituted for stock trust and
   identity. A good browser image digest is not a signed helper identity.
2. Derive a bounded canonical DOS application path and fresh profile path
   only from the held identities under qualified ancestors, with text
   re-bound to those same held objects. Future call uses explicit
   lpApplicationName, only the fixed fresh-profile option and about:blank
   initially, no shell, no inherited handles, fixed owned cwd and a verified
   Windows system search environment. Never source body/arguments/profile
   from caller overrides. No Chromium security/sandbox changes.
3. [CREATE_PROCESS_DEBUG_INFO.hFile](https://learn.microsoft.com/en-us/windows/win32/api/minwinbase/ns-minwinbase-create_process_debug_info)
   is documented as the image-file handle and may be NULL.
   [Debug events](https://learn.microsoft.com/en-us/windows/win32/debug/debugging-events)
   describe a read-sharing image handle and suspension before continuing the
   event. This suggests a **candidate** same-loaded-object witness. It must
   be attributable to the exact new kernel process and initial thread
   objects, not just a PID, and compared to the held checkout file ID,
   ACL, length and digest. A separately proven independent suspended
   creation barrier must survive continue/detach without any user code
   running ahead of the verification and lifetime gate. QueryFullProcess-
   ImageName, a reopened matching textual path, or querying after user
   code starts does not prove the loaded object. No debug-dependent runtime
   or sandbox equivalence is assumed; if separation cannot be demonstrated
   on stock completely unmodified Windows, refuse before resume and do
   not pursue undocumented process-image creation as a workaround.
4. Keep the exact install holds through the supervised browser session.
   Before any possible start, publish a same-object/no-replace, flushed
   active-use intent tied to store, lease, receipt, image/profile and an
   attempt nonce. Install/retire/remove must refuse live or unfinished
   intent under the same lease. After start, establish attributable
   process-tree closure; reopen-by-PID, root exit, timeout, and job
   notification or accounting alone do not close the transaction. A
   creation-time no-breakaway job is only a candidate and must preserve
   the actual Chromium sandbox job behavior; refusal or ambiguity keeps
   intent unfinished. Do not assume JOB_OBJECT_MSG_ACTIVE_PROCESS_ZERO is
   a durable or definitive barrier. Death before completion must
   quarantine even if Windows later frees the raw lease.
5. Only after those gates, use the exact signed packed helper on a stock
   standard-user Windows host with controlled local fixture containment.
   Verify the true browser image, attributable renderer/tree, sandbox,
   ready-state closure and no change to the everyday browser. #404’s
   older contained candidate and #597’s single harmless child are prior
   controls, not sufficient authorization. No old-browser run is part of
   this patch.

The smallest next relevant proof is of the documented OS image-object
witness and independent suspension/detach barrier, plus an actual
descendant-closure contract. It does not require first launching Chromium;
any use of a debug launch here is outside the scope of this patch.
