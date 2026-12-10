#!/bin/bash
set -euo pipefail
[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || exit 77
umask 077
# Use the public temp anchor so the second principal can reach an explicit
# control. Set only this disposable tree's modes; don't alter the host.
root=$(mktemp -d /private/tmp/chvm-mac-second-user.XXXXXX)
trap '/bin/rm -rf -- "$root"' EXIT
base=$(cd "$(dirname "$0")" && pwd)
xcrun clang -std=c17 -Wall -Wextra -Werror "$base/rotate.c" -o "$root/rotate"
xcrun clang -std=c17 -Wall -Wextra -Werror "$base/probe.c" -o "$root/probe"
mkdir -m 700 "$root/store"
/bin/chmod -N "$root" "$root/store"
printf 'visible-fixture\n' > "$root/positive"
/bin/chmod 0755 "$root"
/bin/chmod 0644 "$root/positive"
/bin/chmod 0755 "$root/probe"
[[ "$("$root/rotate" "$root/store" first)" == synthetic-rotation-ok ]]
[[ "$(/usr/bin/stat -f '%Lp:%l' "$root/store/history")" == 600:1 ]]
[[ "$(/usr/bin/stat -f '%Lp' "$root/store")" == 700 ]]
[[ "$(sudo -n -u nobody "$root/probe" "$root")" == second-user-denied ]]
cmp <(printf 'synthetic-first\n') "$root/store/history"
[[ ! -e "$root/store/new" ]]
[[ "$("$root/rotate" "$root/store" second)" == synthetic-rotation-ok ]]
cmp <(printf 'synthetic-second\n') "$root/store/history"
echo 'APFS fixture: working second-UID control, access refused to the private store, and owner rotation still worked.'
