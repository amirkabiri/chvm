"""Disposable stock Linux staging fixture. No browser or user paths."""
import ctypes
import errno
import hashlib
import json
import os
import platform
import re
import runpy
import secrets
import stat
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path

DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
FILE = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
VERSION = "153.9.0esr"
INVENTORY = runpy.run_path(str(Path(__file__).parent.parent
                             / "firefox-uninstall-plan" / "firefox_1539_inventory.py"))
RECEIPT = INVENTORY["receipt_bytes"]()
MEMBER = "inert-content.bin"
MEMBER_BYTES = b"inert-browser-content-not-an-executable"
RECEIPT_NAME = "verified-artifact.json"
PROVIDER_PARTS = ("providers", "firefox-mozilla", "linux64")
EXACT_ROOT = "chvm-firefox-exact-"
EXACT_DIR = "firefox"
EXACT_LEAF = "removed-files"
EXACT_PATH = EXACT_DIR + "/" + EXACT_LEAF
EXACT_RECORD = "exact-fixture.json"
EXACT_OUTSIDE = "exact-outside-empty"
EXACT_CASES = (
    ("wrong-path", "removed-files-copy", b"", False, False, False, "Wrong exact member names"),
    ("wrong-length", EXACT_LEAF, b"x", False, False, False, "Wrong inert inventory hash"),
    ("wrong-hash", EXACT_LEAF, b"", True, False, False, "Wrong inert inventory hash"),
    ("extra-entry", EXACT_LEAF, b"", False, True, False, "Wrong exact member names"),
    ("hard-link", EXACT_LEAF, b"", False, False, True, "Unexpected fixture type or owner"),
)
CONTROLS = (
    ("inventory-extra", MEMBER_BYTES, True, "Unexpected inert inventory member"),
    ("inventory-missing", None, False, "Missing inert inventory member"),
    ("inventory-drift", b"X" + MEMBER_BYTES[1:], False, "Wrong inert inventory hash"),
)
MOVE = ctypes.CDLL(None, use_errno=True).renameat2
MOVE.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint)
MOVE.restype = ctypes.c_int


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


@contextmanager
def held(name, flags, parent=None):
    fd = os.open(name, flags, dir_fd=parent)
    try:
        info = os.fstat(fd)
        expected = stat.S_ISDIR(info.st_mode) if flags == DIR else stat.S_ISREG(info.st_mode) and info.st_nlink == 1
        check(expected and info.st_uid == os.geteuid(), "Unexpected fixture type or owner")
        check(stat.S_IMODE(info.st_mode) == (0o700 if flags == DIR else 0o400), "Unexpected fixture mode")
        yield fd
    finally:
        os.close(fd)


def identity(fd):
    info = os.fstat(fd)
    with open("/proc/self/fdinfo/" + str(fd), "rb") as source:
        lines = [row for row in source.read(4097).splitlines() if row.startswith(b"mnt_id:")]
    check(len(lines) == 1, "Missing descriptor mount ID")
    return [info.st_dev, info.st_ino, int(lines[0].split()[1])]


def read_at(parent, name, maximum=512):
    with held(name, FILE, parent) as fd:
        value = os.pread(fd, maximum + 1, 0)
        check(len(value) <= maximum, "Fixture value too large")
        return value


def seed_at(parent, name, value):
    fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC,
                 0o400, dir_fd=parent)
    try:
        check(os.write(fd, value) == len(value), "Short fixture seed")
    finally:
        os.close(fd)


@contextmanager
def provider_at(base, lock=False):
    with held(PROVIDER_PARTS[0], DIR, base) as providers:
        with held(PROVIDER_PARTS[1], DIR, providers) as firefox:
            name = PROVIDER_PARTS[2] + (".lock" if lock else "")
            with held(name, DIR, firefox) as directory:
                yield directory


def candidate(parent, name, content=MEMBER_BYTES, extra=False):
    os.mkdir(name, 0o700, dir_fd=parent)
    with held(name, DIR, parent) as fd:
        seed_at(fd, RECEIPT_NAME, RECEIPT)
        if content is not None:
            seed_at(fd, MEMBER, content)
        if extra:
            seed_at(fd, "extra-inert.txt", b"extra inert member")


def move_noreplace(parent, destination, name):
    return 0 if MOVE(parent, VERSION.encode(), destination, name.encode(), 1) == 0 else ctypes.get_errno()


def admit_fixture_record(stage, name, live, detached):
    """Read-only fixture gate; it cannot delete, rename, or resolve another target."""
    record = json.loads(read_at(stage, name))
    check(isinstance(record, list) and len(record) == 3
          and all(type(part) is int and part > 0 for part in record), "Invalid fixture identity record")
    check(identity(detached) == record and identity(live) != record, "Wrong post-move identity")
    return record


def check_refusals(stage, live, detached):
    cases = (
        ("missing-intent.json", FileNotFoundError, None),
        ("truncated-intent.json", json.JSONDecodeError, None),
        ("wrong-type-intent.json", RuntimeError, "Invalid fixture identity record"),
        ("active-intent.json", RuntimeError, "Wrong post-move identity"),
        ("foreign-mount-intent.json", RuntimeError, "Wrong post-move identity"),
        ("linked-intent.json", OSError, errno.ELOOP),
        ("hardlinked-intent.json", RuntimeError, "Unexpected fixture type or owner"),
    )
    for name, expected_error, detail in cases:
        before = (identity(live), identity(detached), sorted(os.listdir(stage)))
        try:
            admit_fixture_record(stage, name, live, detached)
        except expected_error as failure:
            if isinstance(detail, int):
                check(failure.errno == detail, "Unexpected link refusal result")
            elif detail is not None:
                check(str(failure) == detail, "Unexpected record refusal result")
        else:
            raise RuntimeError("Untrusted record unexpectedly admitted")
        check((identity(live), identity(detached), sorted(os.listdir(stage))) == before,
              "Record observation changed a fixture")


def hardlinked_record_snapshot(base, stage, expected):
    """Observe the fixed outside scratch sentinel, not a recovery input."""
    fd = os.open("outside-intent.json", FILE, dir_fd=base)
    try:
        outside = os.fstat(fd)
        staged = os.stat("hardlinked-intent.json", dir_fd=stage, follow_symlinks=False)
        check(stat.S_ISREG(outside.st_mode) and outside.st_uid == os.geteuid()
              and stat.S_IMODE(outside.st_mode) == 0o400 and outside.st_nlink == staged.st_nlink == 2,
              "Unexpected hard-link control type, owner, mode or count")
        check((outside.st_dev, outside.st_ino) == (staged.st_dev, staged.st_ino),
              "Hard-link control does not refer to its outside sentinel")
        value = os.pread(fd, 513, 0)
        check(value == expected, "Hard-linked intent control must have otherwise valid bytes")
        return identity(fd), outside.st_nlink, value
    finally:
        os.close(fd)


def check_file_row(fd, mount, row):
    check(row["type"] == "file" and 0 <= row["size"] <= 512, "Unexpected inert inventory row")
    check(identity(fd)[2] == mount, "Unexpected inert inventory mount")
    value = os.pread(fd, row["size"] + 1, 0)
    check(len(value) == row["size"] and hashlib.sha256(value).hexdigest() == row["sha256"],
          "Wrong inert inventory hash")


def compare_inventory(directory, same_mount, expected):
    """Bounded descriptor-only comparison for the two literal inert members."""
    seen = set()
    with os.scandir(directory) as entries:
        for entry in entries:
            name = entry.name
            check(name in expected and name not in seen, "Unexpected inert inventory member")
            with held(name, FILE, directory) as fd:
                check_file_row(fd, same_mount, expected[name])
            seen.add(name)
    check(seen == set(expected), "Missing inert inventory member")


def protected_identities(base, parent, live):
    result = []
    for directory, name in ((base, "installed.json"), (parent, "profile"), (parent, "sibling"),
                            (live, RECEIPT_NAME), (live, MEMBER)):
        with held(name, FILE, directory) as fd:
            result.append(identity(fd))
    return result


def verify_inventory_controls(base, parent, stage, live, detached):
    active = json.loads(read_at(stage, "active-intent.json"))
    check(identity(live) == active, "Fresh reader did not hold the writer's replacement")
    writer_identities = json.loads(read_at(stage, "protected-identities.json"))
    check(protected_identities(base, parent, live) == writer_identities,
          "Fresh reader did not hold the writer's protected files")
    # Use the complete authorized data to select only its receipt row for this
    # descriptor-held projection. The second member is inert test content.
    reviewed = INVENTORY["read_reviewed_inventory"]()
    partial = {RECEIPT_NAME: reviewed[RECEIPT_NAME]}
    complete = partial | {MEMBER: {
        "type": "file", "size": len(MEMBER_BYTES), "sha256": hashlib.sha256(MEMBER_BYTES).hexdigest(),
    }}
    compare_inventory(live, active[2], complete)
    compare_inventory(detached, active[2], partial)
    for name, _, _, error in CONTROLS:
        with held(name, DIR, stage) as control:
            record = admit_fixture_record(stage, name + ".json", live, control)
            check(record[2] == active[2], "Cross-mount inventory control")
            def snapshot():
                return identity(control), {entry: read_at(control, entry) for entry in os.listdir(control)}
            before = snapshot()
            try:
                compare_inventory(control, record[2], complete)
            except RuntimeError as failure:
                check(str(failure) == error, "Wrong inventory refusal")
            else:
                raise RuntimeError("Invalid inventory was admitted")
            check(snapshot() == before, "Inventory refusal changed its staged control")
    admit_fixture_record(stage, "intent.json", live, detached)
    compare_inventory(detached, active[2], partial)
    compare_inventory(live, active[2], complete)
    with held(VERSION, DIR, parent) as still_live:
        check(identity(live) == identity(still_live) == active, "Fresh install identity changed")
        check(protected_identities(base, parent, still_live) == writer_identities,
              "Inventory check changed a protected file identity")
    print("Locked inventory reader matched the reviewed receipt in both held wrappers, refused extra, missing and same-size hash drift, and preserved the fresh pin.")


def verify(root, inventory=False):
    with held(root, DIR) as base, provider_at(base) as parent, held("stage", DIR, parent) as stage:
        with held(VERSION, DIR, parent) as live, held("detached", DIR, stage) as detached:
            admit_fixture_record(stage, "intent.json", live, detached)
            expected = read_at(stage, "intent.json")
            before = hardlinked_record_snapshot(base, stage, expected)
            check_refusals(stage, live, detached)
            check(hardlinked_record_snapshot(base, stage, expected) == before,
                  "Refusal changed the outside hard-link sentinel")
            check(read_at(live, "verified-artifact.json") == read_at(detached, "verified-artifact.json") == RECEIPT,
                  "Receipts must be byte-identical across old and fresh install")
            check(sorted(os.listdir(detached)) == ["verified-artifact.json"],
                  "Partial staged tree has an unexpected member")
            check(read_at(live, MEMBER) == MEMBER_BYTES, "Fresh install lost its identical content marker")
            if inventory:
                verify_inventory_controls(base, parent, stage, live, detached)
                check(hardlinked_record_snapshot(base, stage, expected) == before,
                      "Inventory check changed the outside hard-link sentinel")
        check(read_at(parent, "profile") == b"keep profile" and read_at(parent, "sibling") == b"keep sibling"
              and read_at(base, "installed.json") == b"keep Chromium", "Protected fixture bytes changed")


def check_names(directory, expected):
    remaining = set(expected)
    with os.scandir(directory) as entries:
        for entry in entries:
            check(entry.name in remaining, "Wrong exact member names")
            remaining.remove(entry.name)
    check(not remaining, "Wrong exact member names")


@contextmanager
def exact_projection(wrapper, mount, *, active=False, present=True, data=None):
    rows = (INVENTORY["read_reviewed_inventory"]() if data is None
            else INVENTORY["admit_reviewed_inventory"](data))
    check(rows[EXACT_DIR] == {"type": "directory"} and rows[EXACT_PATH]["size"] == 0,
          "Wrong exact fixture projection")
    check(identity(wrapper)[2] == mount, "Wrong exact wrapper mount")
    check_names(wrapper, (RECEIPT_NAME, EXACT_DIR, MEMBER) if active else (RECEIPT_NAME, EXACT_DIR))
    with held(RECEIPT_NAME, FILE, wrapper) as receipt, held(EXACT_DIR, DIR, wrapper) as directory:
        check_file_row(receipt, mount, rows[RECEIPT_NAME])
        check(identity(directory)[2] == mount, "Wrong exact fixture directory mount")
        check_names(directory, (EXACT_LEAF,) if present else ())
        if present:
            with held(EXACT_LEAF, FILE, directory) as member:
                check_file_row(member, mount, rows[EXACT_PATH])
                yield receipt, directory, member
        else:
            yield receipt, directory, None


def seed_exact_leaf(wrapper, base, name=EXACT_LEAF, contents=b"", extra=False, link=False):
    os.mkdir(EXACT_DIR, 0o700, dir_fd=wrapper)
    with held(EXACT_DIR, DIR, wrapper) as directory:
        if link:
            os.link(EXACT_OUTSIDE, name, src_dir_fd=base, dst_dir_fd=directory, follow_symlinks=False)
        else:
            seed_at(directory, name, contents)
        if extra:
            seed_at(directory, "extra-inert", b"keep extra negative fixture")


def exact_controls(base, stage):
    seed_at(base, EXACT_OUTSIDE, b"")
    for name, member_name, value, bad_receipt, extra, link, _ in EXACT_CASES:
        os.mkdir(name, 0o700, dir_fd=stage)
        with held(name, DIR, stage) as wrapper:
            seed_at(wrapper, RECEIPT_NAME, b"X" + RECEIPT[1:] if bad_receipt else RECEIPT)
            seed_exact_leaf(wrapper, base, member_name, value, extra, link)


def exact_state(base, parent, stage, live, detached, lease, nonce, *, remove):
    active = json.loads(read_at(stage, "active-intent.json"))
    snapshot = json.loads(read_at(stage, EXACT_RECORD, 1024))
    mount = identity(base)[2]
    check(snapshot["nonce"] == nonce and snapshot["base"] == identity(base)
          and snapshot["stage"] == identity(stage) and snapshot["active"] == identity(live) == active
          and snapshot["detached"] == admit_fixture_record(stage, "intent.json", live, detached)
          and all(identity(fd)[2] == mount for fd in (parent, stage, live, detached, lease)),
          "Exact boundary does not match the writer's private fixture")
    check(exact_outside_witness(base, stage) == snapshot["outside"], "Outside fixture identity changed")
    with exact_projection(live, mount, active=True) as (live_receipt, _, live_member):
        check(snapshot["fresh_member"] == identity(live_member)
              and snapshot["protected"] == protected_identities(base, parent, live),
              "Fresh pin does not match the original witness")
        with exact_projection(detached, mount, present=remove) as (receipt, directory, member):
            check(snapshot["staged_receipt"] == identity(receipt)
                  and snapshot["directory"] == identity(directory), "Wrong held staged identities")
            if remove:
                check(snapshot["member"] == identity(member), "Wrong held member identity")
                exact_refusals(stage, detached, mount)
                # The fixture is private and only the cooperative provider lock owns this path.
                # Never pass a candidate name or a live directory to the single unlink.
                with held("detached", DIR, stage) as by_wrapper, held(EXACT_DIR, DIR, by_wrapper) as by_parent:
                    check(identity(by_wrapper) == identity(detached) and identity(by_parent) == identity(directory),
                          "Exact parent no longer matches the held object")
                    with held(EXACT_LEAF, FILE, by_parent) as by_name:
                        check(identity(by_name) == identity(member), "Exact name no longer matches the held file")
                os.unlink(EXACT_LEAF, dir_fd=directory)
                check(os.fstat(member).st_nlink == 0, "The held zero-byte member was not the unlinked object")
            check_names(directory, ())
        with exact_projection(detached, mount, present=False) as (receipt, directory, _):
            check(identity(receipt) == snapshot["staged_receipt"] and identity(directory) == snapshot["directory"],
                  "Detached receipt or directory changed")
        with held(VERSION, DIR, parent) as latest:
            check(identity(latest) == identity(live) == active, "Fresh pin name no longer matches the held object")
            with exact_projection(latest, mount, active=True) as (latest_receipt, _, latest_member):
                check(identity(latest_receipt) == identity(live_receipt)
                      and identity(latest_member) == identity(live_member), "Fresh receipt or member changed")
        check(protected_identities(base, parent, live) == snapshot["protected"]
              and read_at(live, MEMBER) == MEMBER_BYTES and read_at(parent, "profile") == b"keep profile"
              and read_at(parent, "sibling") == b"keep sibling" and read_at(base, "installed.json") == b"keep Chromium",
              "Exact boundary changed protected identity or contents")
    check(exact_outside_witness(base, stage) == snapshot["outside"], "Outside fixture identity changed")


def exact_outside_witness(base, stage):
    with held("hard-link", DIR, stage) as control, held(EXACT_DIR, DIR, control) as directory:
        source = os.stat(EXACT_OUTSIDE, dir_fd=base, follow_symlinks=False)
        alias = os.stat(EXACT_LEAF, dir_fd=directory, follow_symlinks=False)
        check(stat.S_ISREG(source.st_mode) and stat.S_IMODE(source.st_mode) == 0o400
              and source.st_uid == os.geteuid() and source.st_size == 0
              and source.st_nlink == alias.st_nlink == 2
              and (source.st_dev, source.st_ino) == (alias.st_dev, alias.st_ino),
              "The outside test sentinel did not keep its two empty links")
        return [source.st_dev, source.st_ino]


def exact_refusals(stage, detached, mount):
    header = INVENTORY["reviewed_header"]()
    rows = INVENTORY["read_reviewed_inventory"]()
    wrong_meta = header.replace(b'"platform":"linux64"', b'"platform":"linux-aarch64"')
    wrong_meta += b"\n" + INVENTORY["json_lines"](rows)
    rows[EXACT_PATH]["sha256"] = "0" * 64
    wrong_member = header + b"\n" + INVENTORY["json_lines"](rows)
    for manifest, reason in ((wrong_meta, "Reviewed inventory metadata mismatch"),
                             (wrong_member, "Reviewed wrapper inventory SHA-256 mismatch")):
        try:
            with exact_projection(detached, mount, data=manifest):
                raise AssertionError("Unreviewed inventory reached the exact boundary")
        except ValueError as failure:
            check(str(failure) == reason, "Wrong inventory-binding refusal")
    for name, member, _, _, extra, link, reason in EXACT_CASES:
        with held(name, DIR, stage) as wrapper, held(EXACT_DIR, DIR, wrapper) as directory:
            def snapshot_member():
                value = os.stat(member, dir_fd=directory, follow_symlinks=False)
                return (value.st_dev, value.st_ino, value.st_mode, value.st_nlink,
                        value.st_size, value.st_mtime_ns, value.st_ctime_ns)
            before = snapshot_member()
            try:
                with exact_projection(wrapper, mount):
                    raise AssertionError("A negative fixture reached the exact boundary")
            except RuntimeError as failure:
                check(str(failure) == reason, "Wrong exact preflight refusal")
            check(snapshot_member() == before, "Negative preflight changed its fixture")
            check_names(directory, (member, "extra-inert") if extra else (member,))
            if link:
                check(before[3] == 2, "Hard-link control did not retain both links")


def run_exact_boundary(root, nonce, *, remove):
    check(re.fullmatch(r"[0-9a-f]{32}", nonce), "Wrong fixture token")
    with held(root, DIR) as base, provider_at(base) as parent, provider_at(base, lock=True) as lease:
        with held("stage", DIR, parent) as stage, held(VERSION, DIR, parent) as live:
            with held("detached", DIR, stage) as detached:
                exact_state(base, parent, stage, live, detached, lease, nonce, remove=remove)
        with provider_at(base, lock=True) as latest_lease:
            check(identity(latest_lease) == identity(lease), "Canonical fixture lock changed")
    if remove:
        print("Exact staged zero-byte member unlinked after seven refusals; fresh pin and receipts preserved.")
    else:
        print("Fresh locked reopen verified only the staged zero-byte member is gone.")


def main():
    check(os.getuid() == os.geteuid() > 0 and platform.machine() == "x86_64"
          and platform.freedesktop_os_release().get("VERSION_ID") == "24.04", "Require unprivileged Ubuntu 24.04 x64")
    os.umask(0o077)
    seed_exact = sys.argv[1:] == ["--seed-exact-boundary"]
    seed_only = seed_exact or sys.argv[1:] == ["--seed-only"]
    if len(sys.argv) == 4 and sys.argv[2] in ("--locked-exact-remove", "--locked-exact-reopen"):
        root = Path(sys.argv[1])
        check(root.parent == Path(os.environ["RUNNER_TEMP"]) and root.name.startswith(EXACT_ROOT),
              "Refuse exact input outside the disposable fixture")
        run_exact_boundary(root, sys.argv[3], remove=sys.argv[2] == "--locked-exact-remove")
        return
    if not seed_only and (len(sys.argv) == 2 or len(sys.argv) == 3):
        inventory = sys.argv[2:] == ["--locked-inventory"]
        check(len(sys.argv) == 2 or inventory, "Unexpected reader arguments")
        root = Path(sys.argv[1])
        check(root.parent == Path(os.environ["RUNNER_TEMP"]) and root.name.startswith("chvm-firefox-inert-"),
              "Refuse input outside the disposable fixture")
        verify(root, inventory)
        return
    check(seed_only or len(sys.argv) == 1, "Unexpected fixture arguments")
    root = tempfile.mkdtemp(prefix=EXACT_ROOT if seed_exact else "chvm-firefox-inert-",
                            dir=os.environ["RUNNER_TEMP"])
    with held(root, DIR) as base:
        (Path(root).joinpath(*PROVIDER_PARTS)).mkdir(mode=0o700, parents=True)
        with provider_at(base) as parent:
            os.mkdir("stage", 0o700, dir_fd=parent)
        seed_at(base, "installed.json", b"keep Chromium")
        with provider_at(base) as parent, held("stage", DIR, parent) as stage:
            seed_at(parent, "profile", b"keep profile")
            seed_at(parent, "sibling", b"keep sibling")
            candidate(parent, VERSION, content=None if seed_exact else MEMBER_BYTES)
            if seed_exact:
                with held(VERSION, DIR, parent) as initial:
                    seed_exact_leaf(initial, base)
            os.mkdir("occupied", 0o700, dir_fd=stage)
            with held(VERSION, DIR, parent) as live, held("occupied", DIR, stage) as occupied:
                old, preexisting = identity(live), identity(occupied)
                check(len({identity(fd)[2] for fd in (base, parent, stage, live, occupied)}) == 1, "Cross-mount fixture")
                check(move_noreplace(parent, stage, "occupied") == errno.EEXIST, "Occupied destination was not refused")
                with held("occupied", DIR, stage) as still_occupied, held(VERSION, DIR, parent) as still_live:
                    check(identity(still_occupied) == preexisting and identity(still_live) == old, "Collision changed identity")
                intent = json.dumps(old).encode()
                seed_at(stage, "intent.json", intent)
                seed_at(base, "outside-intent.json", intent)
                os.link("outside-intent.json", "hardlinked-intent.json",
                        src_dir_fd=base, dst_dir_fd=stage, follow_symlinks=False)
                check(move_noreplace(parent, stage, "detached") == 0, "Cannot stage inert wrapper")
                check(VERSION not in os.listdir(parent), "Original wrapper name remains active")
                with held("detached", DIR, stage) as moved:
                    check(identity(moved) == old, "Staged wrapper changed identity")
                candidate(parent, VERSION)
                with held(VERSION, DIR, parent) as replacement:
                    active = identity(replacement)
                    if seed_exact:
                        seed_exact_leaf(replacement, base)
                seed_at(stage, "truncated-intent.json", b"[1,")
                seed_at(stage, "wrong-type-intent.json", json.dumps([old[0], str(old[1]), old[2]]).encode())
                seed_at(stage, "active-intent.json", json.dumps(active).encode())
                seed_at(stage, "foreign-mount-intent.json", json.dumps([old[0], old[1], old[2] + 1]).encode())
                os.symlink("intent.json", "linked-intent.json", dir_fd=stage)
                if seed_exact:
                    exact_controls(base, stage)
                    nonce = secrets.token_hex(16)
                    mount = identity(base)[2]
                    with held(VERSION, DIR, parent) as active_fd, held("detached", DIR, stage) as detached:
                        with exact_projection(active_fd, mount, active=True) as (_, _, fresh):
                            with exact_projection(detached, mount) as (receipt, directory, member):
                                snapshot = {
                                    "nonce": nonce, "base": identity(base), "stage": identity(stage),
                                    "active": identity(active_fd), "detached": identity(detached),
                                    "fresh_member": identity(fresh), "staged_receipt": identity(receipt),
                                    "directory": identity(directory), "member": identity(member),
                                    "protected": protected_identities(base, parent, active_fd),
                                    "outside": exact_outside_witness(base, stage),
                                }
                        record = json.dumps(snapshot, separators=(",", ":")).encode()
                        check(len(record) <= 1024, "Exact fixture record is too large")
                        seed_at(stage, EXACT_RECORD, record)
                else:
                    # Only the writer-created literal in the verified detached
                    # scratch directory. The reader process never mutates files.
                    with held(VERSION, DIR, parent) as active_fd, held("detached", DIR, stage) as detached:
                        record = admit_fixture_record(stage, "intent.json", active_fd, detached)
                        with held(MEMBER, FILE, detached) as member:
                            check(os.pread(member, len(MEMBER_BYTES) + 1, 0) == MEMBER_BYTES, "Unexpected inert member")
                            check(identity(member)[2] == record[2], "Unexpected inert member mount")
                            os.unlink(MEMBER, dir_fd=detached)
                        check(identity(detached) == record, "Detached identity changed")
                        check(read_at(active_fd, MEMBER) == MEMBER_BYTES, "Fresh active marker changed")
            if seed_only and not seed_exact:
                with held(VERSION, DIR, parent) as live:
                    seed_at(stage, "protected-identities.json",
                            json.dumps(protected_identities(base, parent, live)).encode())
                for name, content, extra, _ in CONTROLS:
                    candidate(stage, name, content, extra)
                    with held(name, DIR, stage) as staged:
                        seed_at(stage, name + ".json", json.dumps(identity(staged)).encode())
    if seed_only:
        print(json.dumps({"root": root, "nonce": nonce}) if seed_exact else root)
        return
    # The writer stops at the partial boundary, closes descriptors, and
    # does not resume cleanup or simulate a power loss.
    subprocess.run([sys.executable, __file__, str(root)], check=True, timeout=5)
    print("Fresh reader observed partial detached content and preserved the identical active member.")
    print("Fresh reader refused seven missing, malformed, wrong-identity or linked transaction records.")
    print("Native inert no-replace move passed: collision refused, old identity moved, separate reader preserved new pin and sentinels.")


if __name__ == "__main__":
    main()
