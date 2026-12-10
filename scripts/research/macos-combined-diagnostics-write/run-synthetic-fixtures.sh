#!/bin/bash
set -euo pipefail
[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || exit 77
umask 077
root=$(mktemp -d "$HOME/chvm-mac-combined.XXXXXX")
active=
cleanup() {
  if [[ -n "$active" ]]; then kill -KILL "$active" 2>/dev/null || true; wait "$active" 2>/dev/null || true; fi
  /bin/rm -rf -- "$root"
}
trap cleanup EXIT
base=$(cd "$(dirname "$0")" && pwd)
xcrun clang -std=c17 -Wall -Wextra -Werror "$base/probe.c" -o "$root/probe"

for name in good alt unsafe; do
  mkdir -m 700 "$root/$name" "$root/$name/.chvm-synthetic"
  /bin/chmod -N "$root/$name" "$root/$name/.chvm-synthetic"
done
/bin/chmod +a 'everyone allow readattr' "$root/unsafe"
p="$root/good/.chvm-synthetic"
[[ "$("$root/probe" "$p" first)" == synthetic-write-ok ]]
cmp <(printf 'synthetic-first\n') "$p/command-diagnostics/history"
/bin/chmod 0755 "$p"
[[ "$("$root/probe" "$p" second)" == synthetic-write-ok ]]
[[ "$(/usr/bin/stat -f '%Lp' "$p/command-diagnostics")" == 700 ]]
cmp <(printf 'synthetic-second\n') "$p/command-diagnostics/history"
ln -s good "$root/via-link"

refused() {
  local result rc=0
  result=$("$root/probe" "$1" first) || rc=$?
  [[ "$rc" == 4 && "$result" == synthetic-write-refused ]]
}
refused "$root/unsafe/.chvm-synthetic"
refused "$root/via-link/.chvm-synthetic"
[[ ! -e "$root/unsafe/.chvm-synthetic/command-diagnostics" ]]
[[ "$("$root/probe" "$p" first)" == synthetic-write-ok ]]
"$root/probe" "$p" stop-before-publish > "$root/ready" &
active=$!
for ((i=0;i<100;i++)); do
  if [[ -s "$root/ready" && "$(ps -o state= -p "$active" || true)" == *T* ]]; then break; fi
  sleep 0.05
done
[[ "$(cat "$root/ready")" == stage-ready && "$(ps -o state= -p "$active")" == *T* ]]
mv "$root/good" "$root/moved"
mv "$root/alt" "$root/good"
kill -CONT "$active"
rc=0
wait "$active" || rc=$?
active=
[[ "$rc" == 4 && "$(tail -n 1 "$root/ready")" == synthetic-write-refused ]]
[[ ! -e "$p/command-diagnostics" ]]
moved="$root/moved/.chvm-synthetic/command-diagnostics"
cmp <(printf 'synthetic-first\n') "$moved/history"
[[ ! -e "$moved/staging" ]]
echo 'Combined fixture: private history creation/rotation below the stock runner home and fail-closed ancestor swap verified.'
