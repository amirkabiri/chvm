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
and [`FILE_RENAME_INFO`](https://learn.microsoft.com/windows/win32/api/winbase/ns-winbase-file_rename_info)
document the relative-directory inputs; the stock-runner result, not the
documentation alone, determines whether this precise Win32 rename
shape is accepted. There is no path-only fallback.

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

No browser bytes, archive parser, CLI command, package, user preference,
real receipt, signer or production helper is added. A successful fixture is
not independent-process fault tolerance, an access-control policy change,
an end-user storage route, or Windows Chromium support.
