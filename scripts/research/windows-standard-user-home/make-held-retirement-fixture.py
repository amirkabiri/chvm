"""Generate a test-only include tree in a fresh harness slot (never in source)."""
import hashlib
from pathlib import Path
import re
import sys


def swap_once(source, old, new):
    if source.count(old) != 1:
        raise ValueError(f"fixture expects exactly one qualified source token: {old!r}")
    return source.replace(old, new, 1)


source = Path(__file__).resolve().parents[2] / "windows-m70-native"
out = Path(sys.argv[1]).resolve()
if out.name != "held-retirement-includes" or source in out.parents or out in source.parents:
    raise ValueError("fixture output must be an independent harness include directory")
files = {
    name: (source / name).read_text(encoding="utf-8")
    for name in (
        "host_lease.hpp", "retirement_policy.hpp", "stage.hpp",
        "transaction.hpp", "transaction_io.hpp", "m70-staging-inventory.hpp"
    )
}

inventory = files["m70-staging-inventory.hpp"]
pattern = re.compile(r'(\{ Parent::(root|mei_preload|locales|swiftshader), )"[^"]+", \d+, "[0-9a-f]{64}"( \},)')
ordinal = 0


def member(match):
    global ordinal
    i = ordinal
    ordinal += 1
    # Exactly two non-executable bytes; different for every reviewed ordinal.
    digest = hashlib.sha256(bytes((0xA7, i))).hexdigest()
    return f'{match[1]}"synthetic-{i:02d}.bin", 2, "{digest}"{match[3]}'


inventory = pattern.sub(member, inventory)
if ordinal != 74 or "chrome.exe" in inventory:
    raise ValueError("fixture expects exactly 74 distinct synthetic inventory rows")
files["m70-staging-inventory.hpp"] = inventory
txn = swap_once(files["transaction.hpp"], 'L"chvm-windows-x64-m70-v2"', 'L"chvm-held-retirement-ci-only-v1"')
files["transaction.hpp"] = swap_once(txn, '"chvm-native-stationary-m70-v2:587811:"',
                                     '"chvm-held-retirement-ci-only-v1:"')
files["stage.hpp"] = swap_once(files["stage.hpp"], "{'C', 'H', 'V', 'M', '7', '0', 'S', '1'}",
                              "{'I', 'N', 'E', 'R', 'T', '0', '0', '1'}")
# Only the generated CI Stage grants access to already-held objects.
files["stage.hpp"] = swap_once(files["stage.hpp"], " private:\n  void qualify_children",
                               " private:\n  friend struct InertPostOrder;\n  void qualify_children")
out.mkdir()
for name, content in files.items():
    # The helper harness already includes the ordinary worker. Keep fixture
    # symbols separate, without changing the measured function bodies.
    content = re.sub(r"\bm70_(host|io|native|staging|retirement)\b",
                     r"m70_synthetic_\1", content)
    with (out / name).open("x", encoding="utf-8", newline="\n") as target:
        target.write(content)
