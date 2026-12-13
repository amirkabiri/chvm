# Windows install-only storage: ACL inheritance gate

[#436](https://github.com/amirkabiri/chvm/pull/436) established ordinary/preview
separation in synthetic sibling directories, not production directory admission.
The earlier stock Windows protected-empty-child proof in
[#395](https://github.com/amirkabiri/chvm/pull/395) used only non-inheritable
entries. It cannot tell us what permissions the normal CLI's newly created
directories, marker files, active lock directory or registry replacements get.

This draft supplies a protected owner/System descriptor at **creation**, with
both file and directory inheritance, to a new directory under the job's
disposable workspace. It invokes actual TypeScript storage and lock primitives
to create state, atomically replace the registry, acquire and release a real
lock and reopen the recorded data. Plain-text staging and same-namespace rename
represent installation filesystem actions; the probe never imports an existing
installation, runs any executable from that storage, or launches a browser.
The check insists on exact sole allowed principals throughout the generated
paths, inherited rules on descendants, and the current user as owner. A
protected-but-noninheriting root is an independent negative control. No
existing ACL, user folder or chvm registry is changed.

Microsoft documents
[security at directory creation](https://learn.microsoft.com/windows/win32/api/fileapi/nf-fileapi-createdirectoryw)
and [file/directory ACL inheritance](https://learn.microsoft.com/windows/desktop/FileIO/file-security-and-access-rights).
It also documents that [same-volume moves may preserve original
permissions](https://learn.microsoft.com/troubleshoot/windows-server/windows-security/inherited-permissions-not-automatically-update).
The future path should stage **inside** the admitted private root; do not
import or promote files from a differently secured source. The probe doesn't
prove directory identity over time or the safety of any production location.
A later gate must admit complete ancestor paths by handle, retain the relevant
identity through operations or perform them relative to held handles, reject
ambiguous topology and existing unsafe state, and test normal user and second
user access separately. Only then evaluate integration with actual install,
lookup and uninstall. Keep the current CLI and Windows EAP unchanged.
