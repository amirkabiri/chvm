# Held Windows image identity (inert research)

The public [CreateProcessW API](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-createprocessw)
takes an application name, not our already-open file handle. The documented
[create-process debug event](https://learn.microsoft.com/en-us/windows/win32/debug/debugging-events)
instead supplies an image **file handle** before execution in user mode.
Compare that handle with the retained direct file by volume serial and 128-bit
[file ID](https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_id_info),
not merely by image name or hash.

This owner-run stock Windows x64 experiment builds only two inert marker
programs. It does not attach to an unrelated process, inject or edit process
memory, modify ACLs, or run Chromium. The controller compares the OS event
file handle before any resume. Mismatches (including identical bytes under a
different ID) must be terminated and joined; a matched process can run only
after debugger detachment and validation that its explicit suspension remains.

Even a pass does not establish equivalent behavior under Chromium's sandbox,
different stock hosts, dependency/child image identity, signed distribution,
or resistance to same-user/admin mutation after the admission handles close.
The debug-event transport is an experimental requirement, not an accepted
production design. There is no launch change or browser release in this draft.

A separate install/lookup-only preview can help users find an exact build for
controlled compatibility work. Its docs and release notes must explicitly say
that chvm cannot open it. Do not describe that as Windows launch support.
