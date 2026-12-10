#!/bin/bash
set -euo pipefail
[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || exit 77
umask 077
root=$(mktemp -d "$HOME/chvm-mac-native.XXXXXX")
trap '/bin/rm -rf -- "$root"' EXIT
mkdir -m 700 "$root/home"
xcrun clang -std=c17 -Os -Wall -Wextra -Werror src/native/macos/diagnostic-store.c -o "$root/helper"
store="$root/home/command-diagnostics-macos-v1"
[[ -z "$("$root/helper" read-v1 "$root/home")" && ! -e "$store" ]]
if printf '1\topen\tok\t0\n' | "$root/helper" write-v1 "$root/home"; then exit 1; fi
[[ ! -e "$store" ]]

for i in {1..18}; do
  printf '1\tupdate\tok\t%d\n' "$((i*100))" | "$root/helper" write-v1 "$root/home"
done
"$root/helper" read-v1 "$root/home" > "$root/received"
for i in {18..3}; do printf '1\tupdate\tok\t%d\n' "$((i*100))"; done > "$root/expected"
cmp "$root/received" "$root/expected"
[[ "$(/usr/bin/stat -f '%Lp' "$store")" == 700 ]]
touch -t 200001010000 "$store/slot-00"
[[ "$("$root/helper" read-v1 "$root/home" | wc -l | tr -d ' ')" == 15 ]]

printf interrupted > "$store/next.pending"
[[ "$("$root/helper" read-v1 "$root/home" | wc -l | tr -d ' ')" == 15 ]]
printf '1\topen\tlaunch-dispatched\t200\n' | "$root/helper" write-v1 "$root/home"
[[ ! -e "$store/next.pending" ]]
"$root/helper" read-v1 "$root/home" > "$root/received"
[[ "$(head -n 1 "$root/received")" == "$(printf '1\topen\tlaunch-dispatched\t200')" ]]

printf 'sentinel' > "$root/sentinel"
ln -s "$root/sentinel" "$store/next.pending"
if printf '1\tinstall\tok\t100\n' | "$root/helper" write-v1 "$root/home"; then exit 1; fi
[[ -L "$store/next.pending" && "$(cat "$root/sentinel")" == sentinel ]]
"$root/helper" read-v1 "$root/home" | cmp - "$root/received"
# A selected victim still needs descriptor/ACL proof; an allow ACE on the
# oldest slot must not be bypassed or change any other row.
rm "$store/next.pending"
touch -t 200001010000 "$store/slot-01"
/bin/chmod +a 'everyone allow readattr' "$store/slot-01"
cp "$store/slot-01" "$root/oldest"
if printf '1\tinstall\tok\t100\n' | "$root/helper" write-v1 "$root/home"; then exit 1; fi
cmp "$root/oldest" "$store/slot-01"
[[ ! -e "$store/next.pending" ]]
echo 'Native helper: 16-row rotation, expiry, invalid input, and bounded stale-stage handling verified.'
