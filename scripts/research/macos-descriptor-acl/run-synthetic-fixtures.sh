#!/bin/bash
set -euo pipefail
[[ "$(uname -s)" == Darwin ]] || { echo 'requires stock macOS' >&2; exit 77; }
root=$(mktemp -d "${TMPDIR:-/tmp}/chvm-mac-acl-proof.XXXXXX")
trap '/bin/rm -rf -- "$root"' EXIT
base=$(cd "$(dirname "$0")" && pwd)
xcrun clang -std=c17 -Wall -Wextra -Werror "$base/inspect-acl.c" -o "$root/inspect-acl"
mkdir -m 700 "$root/plain" "$root/with-ace"
/bin/chmod -N "$root/plain" "$root/with-ace"
[[ "$("$root/inspect-acl" "$root/plain")" == acl-property-absent ]]
/bin/chmod +a 'everyone allow readattr' "$root/with-ace"
[[ "$("$root/inspect-acl" "$root/with-ace")" == acl-property-present ]]
ln -s plain "$root/alias"
set +e
alias_result=$("$root/inspect-acl" "$root/alias")
alias_rc=$?
set -e
[[ "$alias_rc" == 6 && "$alias_result" == open-refused ]]
echo 'Stock APFS descriptor: absent ACL, present ACL with unchanged mode 0700, final symlink refused.'
