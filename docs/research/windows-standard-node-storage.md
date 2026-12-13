# Actual Windows standard-user Node storage fixture

[#445](https://github.com/amirkabiri/chvm/pull/445) demonstrated that a
verified standard impersonation token gives inert native filesystem objects
the user as owner, unlike the administrative runner token in [#440](https://github.com/amirkabiri/chvm/pull/440).
This stack checks a stricter claim: **a separate, actual Node process with a
verified standard primary token** owns the files created by the current chvm
storage paths.

The workflow bundles only the storage probe and its normal dependencies, not
the CLI or any browser. It launches the stock runner's Node bytes under one
temporary, local, unelevated fixture account. The harness checks the returned
process token before starting the fixture: exact disposable identity, matching
default owner, no Administrators group even when disabled, no elevation.
The child stages inert files after creating a synthetic protected owner/System
root. It runs the actual chvm state directory, lock and registry functions and
a same-root inert directory rename. The verifier checks owner, rule principals
and inheritance by opened handle during the lock and after release.
No Windows configuration flags, machine defaults, existing ACLs, real chvm
storage, browser, EAP, or package are changed.

This doesn't establish arbitrary path admission, second-user access in this
fixture, signing, a Windows product route or complete install/uninstall
behavior. It is one qualification step for [#399](https://github.com/amirkabiri/chvm/pull/399).
