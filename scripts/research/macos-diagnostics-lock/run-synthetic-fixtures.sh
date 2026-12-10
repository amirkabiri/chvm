#!/bin/bash
set -euo pipefail
[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || exit 77
umask 077
root=$(mktemp -d "${TMPDIR:-/tmp}/chvm-mac-lock-proof.XXXXXX")
holder=
cleanup() {
  if [[ -n "$holder" ]]; then
    kill -KILL "$holder" 2>/dev/null || true
    wait "$holder" 2>/dev/null || true
  fi
  /bin/rm -rf -- "$root"
}
trap cleanup EXIT
base=$(cd "$(dirname "$0")" && pwd)
xcrun clang -std=c17 -Wall -Wextra -Werror "$base/rotate.c" -o "$root/rotate"
for dir in private linked-lock unknown-stage; do
  mkdir -m 700 "$root/$dir"
  /bin/chmod -N "$root/$dir"
done
p="$root/private"
[[ "$("$root/rotate" "$p" first)" == synthetic-rotation-ok ]]
lock_inode=$(/usr/bin/stat -f '%i' "$p/lock")
[[ "$(/usr/bin/stat -f '%Lp:%l:%z' "$p/lock")" == 600:1:0 ]]
"$root/rotate" "$p" hold-partial > "$root/ready" &
holder=$!
for ((i=0;i<100;i++)); do
  [[ -s "$root/ready" ]] && break
  sleep 0.05
done
[[ "$(cat "$root/ready")" == partial-stage-ready ]]
[[ "$(cat "$p/staging")" == incomplete ]]
set +e
result=$("$root/rotate" "$p" second)
rc=$?
set -e
[[ "$rc" == 5 && "$result" == synthetic-lock-busy ]]
cmp <(printf 'synthetic-first\n') "$p/history"
[[ "$(cat "$p/staging")" == incomplete ]]
kill -KILL "$holder"
set +e
wait "$holder"
rc=$?
set -e
holder=
[[ "$rc" == 137 ]]
cmp <(printf 'synthetic-first\n') "$p/history"
[[ "$(cat "$p/staging")" == incomplete ]]
[[ "$("$root/rotate" "$p" second)" == synthetic-rotation-ok ]]
cmp <(printf 'synthetic-second\n') "$p/history"
[[ ! -e "$p/staging" && "$(/usr/bin/stat -f '%i' "$p/lock")" == "$lock_inode" ]]
[[ "$(/usr/bin/stat -f '%Lp:%l' "$p/history")" == 600:1 ]]

refuses() {
  local rc=0 result
  result=$("$root/rotate" "$root/$1" first) || rc=$?
  [[ "$rc" == 4 && "$result" == synthetic-rotation-refused && ! -e "$root/$1/history" ]]
}
printf 'sentinel' > "$root/sentinel"
ln -s ../sentinel "$root/linked-lock/lock"
refuses linked-lock
[[ -L "$root/linked-lock/lock" && "$(cat "$root/sentinel")" == sentinel ]]
printf 'unknown' > "$root/unknown-stage/staging"
refuses unknown-stage
[[ "$(cat "$root/unknown-stage/staging")" == unknown ]]
echo 'APFS fixture: nonblocking contention, killed-writer recovery, unchanged lock inode, and complete record views verified.'
