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

# Compile a separate profiler from this exact source. Production is still
# compiled and tested above; diagnostic payloads and paths are never printed.
python3 - "$root" <<'PY'
from pathlib import Path
import sys

root = Path(sys.argv[1])
source = Path("src/native/macos/diagnostic-store.c").read_text()
changes = [
    ('#include <unistd.h>\n', '''#include <unistd.h>
static struct timespec profile[5];
static void mark(int index) {
  if (clock_gettime(CLOCK_MONOTONIC, &profile[index]) != 0) _exit(3);
}
static int measured_flush(int fd) {
  mark(2);
  const int rc = fsync(fd);
  mark(3);
  return rc;
}
'''),
    ('  char *path = strdup', '  mark(0);\n  char *path = strdup'),
    ('            ok = put_row', '            mark(1);\n            ok = put_row'),
    ('&& fsync(fd) == 0 &&', '&& measured_flush(fd) == 0 &&'),
    ('            (void)close(lock);', '''            mark(4);
            if (ok) {
              for (int i = 1; i < 5; ++i) {
                const double ms = (profile[i].tv_sec - profile[i - 1].tv_sec) * 1000.0 +
                  (profile[i].tv_nsec - profile[i - 1].tv_nsec) / 1000000.0;
                fprintf(stderr, "%s%.6f", i == 1 ? "" : ",", ms);
              }
              fputc(10, stderr);
            }
            (void)close(lock);'''),
]
for before, after in changes:
    assert source.count(before) == 1, "native profiler anchor changed"
    source = source.replace(before, after, 1)
(root / "profile.c").write_text(source)
PY
xcrun clang -std=c17 -Os -Wall -Wextra -Werror -I src/native/macos "$root/profile.c" -o "$root/profile"
mkdir -m 700 "$root/profile-home"
for i in {1..48}; do
  printf '1\tupdate\tok\t100\n' | "$root/profile" write-v1 "$root/profile-home" 2>> "$root/profile-times"
done
python3 - "$root/profile-times" <<'PY'
import csv
import json
import math
import sys

with open(sys.argv[1], newline="") as data:
    rows = [tuple(map(float, row)) for row in csv.reader(data)]
assert len(rows) == 48 and all(len(row) == 4 for row in rows)
assert all(math.isfinite(n) and n >= 0 for row in rows for n in row)
names = ("admissionAndLock", "selectionAndStage", "flush", "revalidationAndRename")
print(json.dumps({
    "fullRingSamples": 32,
    "profileStageP95Ms": {name: round(sorted(column)[30], 3)
                         for name, column in zip(names, zip(*rows[16:]))},
}))
PY
