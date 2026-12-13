# Windows LocalAppData anchor qualification

The previous [actual profile test](https://github.com/amirkabiri/chvm/pull/448)
refused the profile directory because Windows assigned it to SYSTEM,
not the exact disposable standard user. It did not create any sibling stores.
This draft tests a distinct, narrower boundary using Windows'
[LocalAppData Known Folder API](https://learn.microsoft.com/windows/win32/api/shlobj_core/nf-shlobj_core-shgetknownfolderpath),
called by the verified standard primary process with no impersonation and
without any request to create, redirect or alter the folder.

The worker requires the OS-resolved path to be a direct or indirect descendant
of its registered profile; it verifies that profile's identity against the
held ancestor. It opens each directory segment natively with no reparse point
or volume change and applies the same drive/ancestry ACL checks. Importantly,
the actual LocalAppData boundary still must be owned by the exact current
user, not SYSTEM or Administrators, with no broadened trust of descendant
storage. A SYSTEM-owned ancestor can pass the previously reviewed stock
ancestor rules, but cannot stand in for the final owner.

Once admitted, the native fixture alone creates two new random inert
directory siblings under the disposable profile's LocalAppData with exact
user/SYSTEM protected ACLs. It compares held identities, treats a case alias
as the same underlying object, and checks an ordinary held rename refusal
against an unheld positive control. Failure of any check disables this
candidate; there is no other path fallback. No existing user or app storage
is modified, no ordinary `CHVM_HOME` route is wired, and no package or browser
is built or run. Cleanup is confined to the fixture's own account and paths.
