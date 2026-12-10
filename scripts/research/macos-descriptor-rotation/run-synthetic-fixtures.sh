#!/bin/bash
set -euo pipefail
[[ "$(uname -s)" == Darwin ]] || { echo 'requires stock macOS' >&2; exit 77; }
umask 077
root=$(mktemp -d "${TMPDIR:-/tmp}/chvm-mac-rotation-proof.XXXXXX")
trap '/bin/rm -rf -- "$root"' EXIT
base=$(cd "$(dirname "$0")" && pwd)
xcrun clang -std=c17 -Wall -Wextra -Werror "$base/rotate.c" -o "$root/rotate"
for name in plain with-ace link hard with-file-ace stage; do
  mkdir -m 700 "$root/$name"
  /bin/chmod -N "$root/$name"
done

[[ "$("$root/rotate" "$root/plain" first)" == synthetic-rotation-ok ]]
[[ "$(cat "$root/plain/history")" == synthetic-first ]]
[[ "$(/usr/bin/stat -f '%Lp:%l' "$root/plain/history")" == 600:1 ]]
first_inode=$(/usr/bin/stat -f '%i' "$root/plain/history")
[[ "$("$root/rotate" "$root/plain" second)" == synthetic-rotation-ok ]]
[[ "$(cat "$root/plain/history")" == synthetic-second ]]
[[ "$(/usr/bin/stat -f '%Lp:%l' "$root/plain/history")" == 600:1 ]]
[[ "$(/usr/bin/stat -f '%i' "$root/plain/history")" != "$first_inode" ]]
[[ ! -e "$root/plain/staging" ]]

refuses() {
  local where=$1
  if "$root/rotate" "$root/$where" first; then
    echo "fixture expected refusal: $where" >&2
    return 1
  else
    [[ "$?" == 4 ]]
  fi
}
/bin/chmod +a 'everyone allow readattr' "$root/with-ace"
[[ "$(/usr/bin/stat -f '%Lp' "$root/with-ace")" == 700 ]]
refuses with-ace
[[ ! -e "$root/with-ace/history" && ! -e "$root/with-ace/staging" ]]

printf 'keep' > "$root/sentinel"
ln -s ../sentinel "$root/link/history"
refuses link
[[ -L "$root/link/history" && "$(cat "$root/sentinel")" == keep && ! -e "$root/link/staging" ]]
ln "$root/sentinel" "$root/hard/history"
refuses hard
[[ "$(cat "$root/hard/history")" == keep && ! -e "$root/hard/staging" ]]

printf 'keep' > "$root/with-file-ace/history"
/bin/chmod +a 'everyone allow readattr' "$root/with-file-ace/history"
[[ "$(/usr/bin/stat -f '%Lp' "$root/with-file-ace/history")" == 600 ]]
refuses with-file-ace
[[ "$(cat "$root/with-file-ace/history")" == keep && ! -e "$root/with-file-ace/staging" ]]

printf 'keep' > "$root/stage/staging"
refuses stage
[[ "$(cat "$root/stage/staging")" == keep && ! -e "$root/stage/history" ]]
echo 'APFS fixture: two descriptor-relative rotations; ACL, symlink, hard link and occupied staging tests preserved old bytes.'
