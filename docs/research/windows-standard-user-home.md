# Windows actual standard-user home ancestry

The [standard Node ownership fixture](https://github.com/amirkabiri/chvm/pull/446)
used minted NTFS scratch, not a real Windows profile. This separate native
experiment creates one disposable ordinary Windows identity and loads only
that identity's newly created OS profile. It verifies the actual primary
token before the worker runs, resolves the user profile from Windows, and
admits each ancestor on the same local NTFS volume through held relative
directory handles. Stock root/ancestor ACL rules derive from
[#395](https://github.com/amirkabiri/chvm/pull/395); the profile itself must
be owned by the exact verified user. Unknown, redirected or untrusted
locations are refused without any fallback or policy change.

Under that held profile this fixture creates two separate, randomly named
private directory siblings. They are neither `.chvm` nor a configured preview
home. It checks two distinct volume/file identity tuples, confirms a
case-alternate alias still identifies only the ordinary sibling, and refuses
a nested candidate. Keeping the preview root open without delete sharing
must reject an ordinary rename; a separate unheld synthetic directory
must rename successfully. Reopening the preview through the held profile
must still return the same identity. Only the fixture's own objects,
temporary account and OS-created profile are cleaned up. No preexisting
user, browser, app, profile, host policy, or package is touched.

The test reads the shared native helper source from the exact #446 commit
rather than duplicating its account and security scaffolding. This is not a
production path: the installed CLI under a real standard process, native
admission across its entire command, rooted state mutations, non-owner access
and separate reviewed release are still required. A failed stock admission
is evidence for [#399](https://github.com/amirkabiri/chvm/pull/399), not a reason
to relax permissions or support arbitrary `CHVM_HOME` overrides.
