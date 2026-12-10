#!/bin/bash
set -euo pipefail
[[ "$(uname -s)" == Darwin ]] || exit 77
umask 077
root=$(mktemp -d "$HOME/chvm-mac-path-proof.XXXXXX")
cleanup() {
  /bin/chmod -N "$root/base/deny-ace" "$root/base/mixed-ace" 2>/dev/null || true
  /bin/rm -rf -- "$root"
}
trap cleanup EXIT
base=$(cd "$(dirname "$0")" && pwd)
xcrun clang -std=c17 -Wall -Wextra -Werror "$base/path.c" -o "$root/probe"
mkdir -m 700 "$root/base" "$root/stock"
/bin/chmod -N "$root/base" "$root/stock"
for name in plain with-ace deny-ace mixed-ace writable; do
  mkdir -m 700 "$root/base/$name" "$root/base/$name/history"
  /bin/chmod -N "$root/base/$name" "$root/base/$name/history"
done
/bin/chmod +a 'everyone allow readattr' "$root/base/with-ace"
/bin/chmod +a 'everyone deny delete' "$root/base/deny-ace"
/bin/chmod +a 'everyone deny delete' "$root/base/mixed-ace"
/bin/chmod +a 'everyone allow readattr' "$root/base/mixed-ace"
/bin/chmod 0777 "$root/base/writable"
ln -s plain "$root/base/link"

[[ "$("$root/probe" --synthetic-base "$root/base" plain/history)" == admitted ]]
refuses() {
  local where=$1 expected=$2 actual
  if actual=$("$root/probe" --synthetic-base "$root/base" "$where"); then
    echo "fixture expected refusal" >&2
    return 1
  else
    [[ "$?" == 3 && "$actual" == "$expected" ]]
  fi
}
refuses with-ace/history refused:1:acl-allow-only
refuses deny-ace/history refused:1:acl-deny-only
refuses mixed-ace/history refused:1:acl-mixed
refuses writable/history refused:1:unsafe-ancestor-mode
refuses link/history refused:1:open-refused
refuses plain/../plain/history refused:2:invalid-component
echo 'Synthetic ACL classification passed: allow-only, deny-only and mixed remain refused. Other path guards also passed.'

# Record the stock candidate outcome without exposing the runner's home or
# requiring it to pass the deliberately conservative no-ACL hypothesis.
if result=$("$root/probe" "$root/stock"); then
  [[ "$result" == admitted ]]
else
  [[ "$?" == 3 && "$result" =~ ^refused:[0-9]+:[a-z-]+$ ]]
fi
printf 'stock-runner-home:%s\n' "$result"
