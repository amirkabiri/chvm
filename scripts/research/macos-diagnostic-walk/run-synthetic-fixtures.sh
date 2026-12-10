#!/bin/bash
set -euo pipefail
[[ "$(uname -s)" == Darwin ]] || exit 77
umask 077
root=$(mktemp -d "$HOME/chvm-mac-path-proof.XXXXXX")
cleanup() {
  /bin/chmod -N "$root/base/deny-ace" "$root/base/mixed-ace" "$root/base/inherit-ace" "$root/base/denied-final/history" 2>/dev/null || true
  /bin/rm -rf -- "$root"
}
trap cleanup EXIT
base=$(cd "$(dirname "$0")" && pwd)
xcrun clang -std=c17 -Wall -Wextra -Werror "$base/path.c" -o "$root/probe"
mkdir -m 700 "$root/base" "$root/stock"
/bin/chmod -N "$root/base" "$root/stock"
for name in plain with-ace deny-ace mixed-ace writable inherit-ace denied-final; do
  mkdir -m 700 "$root/base/$name" "$root/base/$name/history"
  /bin/chmod -N "$root/base/$name" "$root/base/$name/history"
done
/bin/chmod +a 'everyone allow readattr' "$root/base/with-ace"
/bin/chmod +a 'everyone deny delete' "$root/base/deny-ace"
/bin/chmod +a 'everyone deny delete' "$root/base/mixed-ace"
/bin/chmod +a 'everyone allow readattr' "$root/base/mixed-ace"
/bin/chmod +a 'everyone deny delete,file_inherit,directory_inherit' "$root/base/inherit-ace"
/bin/chmod +a 'everyone deny delete' "$root/base/denied-final/history"
/bin/chmod 0777 "$root/base/writable"
ln -s plain "$root/base/link"

[[ "$("$root/probe" --synthetic-base "$root/base" plain/history)" == observation-complete ]]
refuses() {
  local where=$1 expected=$2 actual
  if actual=$("$root/probe" --synthetic-base "$root/base" "$where"); then
    echo "fixture expected refusal" >&2
    return 1
  else
    if [[ "$?" != 3 || "$actual" != "$expected" ]]; then
      printf 'Unexpected synthetic classification: %s\n' "$actual" >&2
      return 1
    fi
  fi
}
refuses with-ace/history refused:1:acl-allow-only
expected=$(printf 'observed:1:non-inheriting-deny-only\nobservation-complete')
[[ "$("$root/probe" --synthetic-base "$root/base" deny-ace/history)" == "$expected" ]]
refuses inherit-ace/history refused:1:acl-deny-inheritable
refuses denied-final/history refused:2:acl-deny-only
refuses mixed-ace/history refused:1:acl-mixed
refuses writable/history refused:1:unsafe-ancestor-mode
refuses link/history refused:1:open-refused
refuses plain/../plain/history refused:2:invalid-component
echo 'Synthetic observation passed: a non-inheriting deny-only ancestor was traversed for metadata only.'

set +e
result=$("$root/probe" "$root/stock")
status=$?
set -e
[[ "$status" == 0 || "$status" == 3 ]]
while IFS= read -r line; do
  [[ "$line" =~ ^(observation-complete|observed:[0-9]+:non-inheriting-deny-only|refused:[0-9]+:[a-z-]+)$ ]]
  printf 'stock-runner-home:%s\n' "$line"
done <<< "$result"
