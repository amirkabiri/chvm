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
cat > "$root/control.c" <<'C'
#include <unistd.h>
#include "diagnostic-record.h"

int main(void) {
  char record[CHVM_MAX_WIRE_RECORD + 1];
  size_t used = 0;
  while (used < sizeof(record)) {
    ssize_t n = read(STDIN_FILENO, record + used, sizeof(record) - used);
    if (n < 0) return 2;
    if (n == 0) break;
    used += (size_t)n;
  }
  return chvm_valid_wire_record(record, used) ? 0 : 2;
}
C
xcrun clang -std=c17 -Os -Wall -Wextra -Werror -I src/native/macos "$root/control.c" -o "$root/control"
for fixture in profile control; do
  /usr/bin/codesign --force --sign - "$root/$fixture"
  /usr/bin/codesign --verify --strict "$root/$fixture"
done

python3 - "$root" <<'PY'
import json
import math
from pathlib import Path
import statistics
import subprocess
import sys
import time

root = Path(sys.argv[1])
record = b"1\tupdate\tok\t100\n"
count = 36
cases = ("fresh", "oneRow", "fullRing")
names = ("admissionAndLock", "selectionAndStage", "flush", "revalidationAndRename")
samples = {case: [] for case in cases}


def run(binary, home):
    start = time.perf_counter_ns()
    result = subprocess.run(
        [root / binary, "write-v1", home],
        input=record, capture_output=True, timeout=2, check=False,
    )
    elapsed_ms = (time.perf_counter_ns() - start) / 1_000_000
    assert result.stdout == b""
    return elapsed_ms, result


def new_home(name):
    home = root / name
    home.mkdir(mode=0o700)
    return home


def seed(home, count):
    for _ in range(count):
        _, result = run("helper", home)
        assert result.returncode == 0 and result.stderr == b""


full = new_home("full")
seed(full, 16)
for index in range(count):
    homes = {
        "fresh": new_home(f"fresh-{index}"),
        "oneRow": new_home(f"one-{index}"),
        "fullRing": full,
    }
    seed(homes["oneRow"], 1)
    for offset in range(len(cases)):
        case = cases[(index + offset) % len(cases)]
        home = homes[case]
        order = ("control", "profile") if (index + offset) % 2 == 0 else ("profile", "control")
        pair = {binary: run(binary, home) for binary in order}
        control_ms, control = pair["control"]
        profile_ms, profile = pair["profile"]
        assert control.returncode == 0 and control.stderr == b""
        if profile.returncode != 0:
            assert profile.stderr == b""
            samples[case].append((control_ms, profile_ms, None))
            continue
        values = tuple(map(float, profile.stderr.decode("ascii").strip().split(",")))
        assert len(values) == len(names) and all(math.isfinite(n) and n >= 0 for n in values)
        samples[case].append((control_ms, profile_ms, values))

    if index % 12 == 11:
        # Read through the uninstrumented helper to check that the synthetic
        # full ring remains valid; this isn't a timed write measurement.
        result = subprocess.run(
            [root / "helper", "read-v1", full],
            capture_output=True, timeout=2, check=False,
        )
        assert result.returncode == 0 and result.stderr == b""
        assert result.stdout == record * 16


def summarize(values):
    ordered = sorted(values)
    return {
        "p50": round(statistics.median(ordered), 3),
        "p95": round(ordered[math.ceil(len(ordered) * 0.95) - 1], 3),
    }


for case in cases:
    rows = samples[case]
    assert len(rows) == count
    completed = [row for row in rows if row[2] is not None]
    assert completed
    print(json.dumps({
        "case": case,
        "attempts": len(rows),
        "completed": len(completed),
        "inertProcessAndPipeMs": summarize([row[0] for row in rows]),
        "wholeSuccessfulWriteMs": summarize([row[1] for row in completed]),
        "perPairDeltaMs": summarize([row[1] - row[0] for row in completed]),
        "writePhaseMs": {
            name: summarize([row[2][index] for row in completed])
            for index, name in enumerate(names)
        },
    }))
PY
