# Windows preview admission: standard-token owner experiment

The [stock runner #440 result](https://github.com/amirkabiri/chvm/pull/440#issuecomment-7672529376)
showed that the real application's inherited DACL can look right while the
actual object owner is wrong. The administrative runner gave normal Node-created
objects the built-in Administrators group as owner, even though the root
belonged to the actual runner user. This is not a finding about an ordinary
end user's token.

This probe creates one disposable ordinary local account using the same
in-memory password and cleanup approach already used in
[#390](https://github.com/amirkabiri/chvm/pull/390). It never changes local
security policy, group membership, runner default settings, or an existing
account. It reads the elevated runner's default-owner category and validates
the disposable token and active thread token separately: no Administrators
membership (even disabled), no elevation, and default owner exactly equal to
token user. [Microsoft's token owner documentation](https://learn.microsoft.com/windows-hardware/drivers/ddi/ntifs/ns-ntifs-_token_owner)
distinguishes a token's default owner from its user.

Inside freshly created local NTFS scratch, it creates a protected inheritable
user/System root with the exact user as explicit owner. Under the verified
standard token, unadorned native create calls make a normal directory, lock
canary and two inert files; it checks ownership and ACEs by handle before and
after a regular same-directory file replacement. That tests native inheritance,
not Node's exact process, library or deployment behavior. Only fixture
categories are logged, never credentials, account names, actual SIDs or raw
ACLs. No package, ordinary storage, browser, or EAP changes.

A production proposal still needs a verified normal **process** token using the
actual chvm module/packed paths, without changing end-user or runner defaults.
If default owner differs from user, leave this optional path unavailable or
prove a separate explicit owner-at-creation path. Don't relax owner acceptance.
User-owned local root topology and held handles, independent non-owner access
checks, and normal command routing remain separate gates for #399.
