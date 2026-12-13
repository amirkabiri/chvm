# Packed inert install-only lease on Windows

[#452](https://github.com/amirkabiri/chvm/pull/452) admitted the verified
ordinary standard user's OS-resolved LocalAppData. This is a stacked
**test-only** route. It keeps that same strict by-handle admission, identity
and rename controls, and holds the admitted ordinary and preview sibling
roots throughout a new test under the real standard primary process.

The job builds the exact checkout, packs locally with scripts disabled,
independently checks tar integrity, and installs that one tar offline in a
fresh consumer. The standard Node driver verifies the sealed installed CLI
entry bytes, then invokes that actual bin. The fixture adapter, not the
shipped package, sends exact explicitly opted-in selectors to the separate
preview root, while all ordinary requests keep the ordinary root. It tests:

- No preview record or transport use with the switch absent or ambiguous;
  no packed invocation when the install-only adapter refuses preview open.
- Actual packed cold/warm install, lookup and uninstall in the preview root.
  The sole accepted cold request and response are in-memory fixture data and
  a ZIP whose `chrome.exe` is plain text, not an executable. The preload
  rejects every subprocess and any unexpected network or extra request.
- Bytewise preservation of the same-label ordinary record, catalog, existing
  lock sentinel and inert file through preview changes; both protected root identities remain held
  and unchanged after the route, and its isolated state is removed.

Neither the adapter nor mock input is added to the package or production
entry point. No browser bytes, processes, npm/publisher permission, EAP,
existing app storage or Windows policy are involved. A production install-only
route still needs separately reviewed native lease distribution and admission,
archive pinning, ownership/reparse checks for its complete actual writes,
and correct user-visible command integration. Keep #399 open.
