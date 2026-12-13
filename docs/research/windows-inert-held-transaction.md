# Windows held inert transaction

[#453](https://github.com/amirkabiri/chvm/pull/453) preserved two root
identities while the exact packed CLI used synthetic state. It did not
confine the CLI's individual descendant writes. This draft advances the
separate write-boundary gate from [#454](https://github.com/amirkabiri/chvm/pull/454)
using only a fixed native fixture on the already qualified LocalAppData
anchor from [#452](https://github.com/amirkabiri/chvm/pull/452).

The same verified standard-user process owns each operation. While both
protected fixture siblings are held, it opens their exact native
identities for scoped writes. It creates fixed inert payload and record
files through a held stage directory, verifies the owner, ACL, link
counts and volume by handle, writes and flushes both files, then promotes
the directory using the exact held parent and a fixed relative name.
[`NtCreateFile`](https://learn.microsoft.com/windows/win32/api/winternl/nf-winternl-ntcreatefile)
and [`FILE_RENAME_INFORMATION`](https://learn.microsoft.com/windows-hardware/drivers/ddi/ntifs/ns-ntifs-_file_rename_information)
document the relative-directory inputs. The first stock run refused the
Win32 wrapper approach (stage 38/87). The [exact native run](https://github.com/amirkabiri/chvm/actions/runs/49149445043/job/151192707985)
passed the documented native relative rename contract, not an absolute-path
fallback.

The fixture:
- Closes and removes an incomplete stage without ever finding a committed
  name. This models explicit interrupted-stage recovery, not power loss.
- Refuses duplicate creation and competing promotion without replacement.
- Reopens the committed directory and verifies it and the two constituent
  files are the exact pre-promotion objects with their expected bytes.
- Marks only those identity-checked handles for removal, with handles
  closed before removing the parent. The ordinary sibling's control
  bytes and identity stay unchanged through the preview work; its own
  synthetic control then gets removed. Nothing real is migrated or freed.

## Separate-process restart check

The supervisor keeps the two inert roots admitted but passes no handles
to either worker. Both worker primary tokens must independently be
the same verified ordinary Windows user. The writer creates one complete
inert commit and a separate payload-only stage and exits without cleaning
them up. After it exits, the supervisor reads their exact identities and
bytes without changing them. A distinct fresh worker re-resolves the
Windows Known Folder, reopens and independently admits both original roots,
looks up only the complete staged record, and verifies the partial stage
still has no record. It checks both stored commit files and the ordinary
control against the captured identities and exact bytes before removing
only those bounded inert files and directories by handle. The supervisor
then confirms there is no residue.

This is a normal process exit and independent reopen; it is not a forced
termination, crash-durability or power-loss guarantee.

No browser bytes, archive parser, CLI command, package, user preference,
real receipt, signer or production helper is added. A successful fixture is
not independent-process fault tolerance, an access-control policy change,
an end-user storage route, or Windows Chromium support.
