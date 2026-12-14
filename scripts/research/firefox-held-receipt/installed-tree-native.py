"""Read-only qualification of one disposable, exact installed Firefox wrapper."""
import hashlib
import json
import os
from pathlib import Path
import platform
import runpy
import stat
import sys
from contextlib import ExitStack

HERE = Path(__file__).parent
NATIVE = runpy.run_path(str(HERE / "held-receipt-native.py"))
INVENTORY = runpy.run_path(str(HERE.parent / "firefox-uninstall-plan" / "firefox_1539_inventory.py"))
DIR = NATIVE["DIR_FLAGS"]
FILE = NATIVE["FILE_FLAGS"]
TARGET = NATIVE["TARGET"]
HOLD = NATIVE["hold"]
MOUNT = NATIVE["mount_id"]
FILESYSTEM = NATIVE["filesystem"]
REQUIRE = NATIVE["require"]
RECEIPT = INVENTORY["RECEIPT_NAME"]
SENTINEL = b'{"fixture":"preserve"}\n'


def stable(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_nlink,
            info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def held_identity(fd):
    return stable(os.fstat(fd)), MOUNT(fd)


def pinned_identity(fd):
    info = os.fstat(fd)
    return (info.st_dev, info.st_ino, info.st_mode, info.st_uid, MOUNT(fd))


def owned_on(fd, uid, filesystem, relative):
    info = os.fstat(fd)
    REQUIRE(info.st_uid == uid and (info.st_mode & 0o7022) == 0
            and (info.st_dev, MOUNT(fd)) == filesystem,
            f"Owner, mode, device or mount mismatch at {relative}")
    return info


def private_directory(fd, uid, filesystem, relative):
    info = owned_on(fd, uid, filesystem, relative)
    REQUIRE(stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o700,
            f"Directory type or private mode mismatch at {relative}")


def read_exact_file(fd, row, uid, filesystem, relative):
    info = owned_on(fd, uid, filesystem, relative)
    REQUIRE(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size == row["size"],
            f"File type, link count or length mismatch at {relative}")
    if relative == RECEIPT:
        NATIVE["observed"](fd, uid, True)

    start = held_identity(fd)
    digest = hashlib.sha256()
    offset = 0
    while offset < row["size"]:
        data = os.pread(fd, min(1024 * 1024, row["size"] - offset), offset)
        REQUIRE(data, f"Short read at {relative}")
        digest.update(data)
        offset += len(data)
    REQUIRE(not os.pread(fd, 1, offset) and digest.hexdigest() == row["sha256"],
            f"File length or SHA-256 mismatch at {relative}")
    REQUIRE(held_identity(fd) == start, f"Held file changed during the read at {relative}")


def known_children(fd, expected, relative):
    missing = set(expected)
    with os.scandir(fd) as entries:
        for entry in entries:
            REQUIRE(entry.name in missing, f"Unexpected entry in {relative}")
            missing.remove(entry.name)
    REQUIRE(not missing, f"Missing reviewed entry in {relative}")


def compare_tree(root, rows, stack, uid, filesystem):
    # Traverse only the finite reviewed inventory. Directory listings check
    # closed membership; they never choose the next directory or file to open.
    directories = {"": root}
    children = {"": set()}
    for relative, row in rows.items():
        parent, _, name = relative.rpartition("/")
        children.setdefault(parent, set()).add(name)
        if row["type"] == "directory":
            children.setdefault(relative, set())

    observations = []
    root_before = held_identity(root)
    for relative, row in rows.items():
        parent, _, name = relative.rpartition("/")
        parent_fd = directories[parent]
        is_directory = row["type"] == "directory"
        flags = DIR if is_directory else FILE
        fd = HOLD(stack, name, flags, parent_fd)
        before = held_identity(fd)
        if is_directory:
            private_directory(fd, uid, filesystem, relative)
            directories[relative] = fd
        else:
            read_exact_file(fd, row, uid, filesystem, relative)
        observations.append((relative, name, fd, parent_fd, flags, before))

    for relative, fd in directories.items():
        known_children(fd, children[relative], relative or "version wrapper")
    for relative, name, fd, parent_fd, flags, before in observations:
        with ExitStack() as rebound:
            current = HOLD(rebound, name, flags, parent_fd)
            REQUIRE(held_identity(fd) == held_identity(current) == before,
                    f"Held or rebound object changed at {relative}")
    REQUIRE(held_identity(root) == root_before, "Held wrapper identity changed")


def validate_install(lab):
    uid = os.geteuid()
    rows = INVENTORY["read_reviewed_inventory"]()
    with ExitStack() as stack:
        base = HOLD(stack, lab, DIR)
        base_info = os.fstat(base)
        filesystem = (base_info.st_dev, MOUNT(base))
        REQUIRE(FILESYSTEM(filesystem[1]) == "ext4", "The stock fixture mount is not ext4")
        private_directory(base, uid, filesystem, "fixture root")
        def private_child(parent, component, label):
            fd = HOLD(stack, component, DIR, parent)
            private_directory(fd, uid, filesystem, label)
            return fd

        home = private_child(base, "browser-home", "home")
        providers = private_child(home, TARGET[0], "providers")
        vendor = private_child(providers, TARGET[1], "Mozilla")
        provider = private_child(vendor, TARGET[2], "provider")
        lease = private_child(vendor, TARGET[2] + ".lock", "provider lock")
        wrapper = private_child(provider, TARGET[3], "version wrapper")
        anchors = (("home", home), ("providers", providers), ("Mozilla", vendor),
                   ("provider", provider), ("provider lock", lease), ("version wrapper", wrapper))
        before = [pinned_identity(fd) for _, fd in anchors]
        baseline = HOLD(stack, "sentinel.before", FILE, base)
        base_info = owned_on(baseline, uid, filesystem, "sentinel witness")
        REQUIRE(stat.S_ISREG(base_info.st_mode) and base_info.st_nlink == 1 and base_info.st_size <= 256,
                "Unexpected sentinel witness shape")
        recorded = json.loads(os.pread(baseline, 257, 0))
        sentinel = HOLD(stack, "installed.json", FILE, home)
        actual = owned_on(sentinel, uid, filesystem, "inert Chromium sentinel")
        REQUIRE(stat.S_ISREG(actual.st_mode) and actual.st_nlink == 1 and actual.st_size == len(SENTINEL)
                and list(stable(actual)) == recorded, "Installer changed the inert sentinel identity")
        REQUIRE(os.pread(sentinel, len(SENTINEL) + 1, 0) == SENTINEL, "Installer changed inert sentinel bytes")

        compare_tree(wrapper, rows, stack, uid, filesystem)

        with ExitStack() as rebound:
            fresh = [HOLD(rebound, "browser-home", DIR, base)]
            for component in TARGET[:3]:
                fresh.append(HOLD(rebound, component, DIR, fresh[-1]))
            fresh.extend((HOLD(rebound, TARGET[2] + ".lock", DIR, fresh[2]),
                          HOLD(rebound, TARGET[3], DIR, fresh[3])))
            REQUIRE([pinned_identity(fd) for fd in fresh] == before
                    and [pinned_identity(fd) for _, fd in anchors] == before,
                    "Canonical held or rebound ancestry changed")
            new_sentinel = HOLD(rebound, "installed.json", FILE, fresh[0])
            REQUIRE(list(stable(os.fstat(sentinel))) == list(stable(os.fstat(new_sentinel))) == recorded
                    and MOUNT(new_sentinel) == filesystem[1]
                    and os.pread(new_sentinel, len(SENTINEL) + 1, 0) == SENTINEL,
                    "Read-only tree check changed the inert sentinel")

    print(json.dumps({
        "pin": TARGET[3], "inventoryRows": len(rows), "fileRows": sum(r["type"] == "file" for r in rows.values()),
        "directoryRows": sum(r["type"] == "directory" for r in rows.values()),
        "verifiedBytes": sum(r.get("size", 0) for r in rows.values()),
        "artifactSha256": INVENTORY["ARCHIVE_SHA256"],
        "inventorySha256": INVENTORY["WRAPPER_INVENTORY_SHA256"],
        "receiptMatched": True, "heldMount": filesystem[1], "filesystem": "ext4",
        "heldAndReboundIdentitiesStable": True, "sentinelUnchanged": True, "browserStarted": False,
    }))


def main():
    distro = platform.freedesktop_os_release()
    REQUIRE(platform.machine() == "x86_64" and distro.get("ID") == "ubuntu"
            and distro.get("VERSION_ID") == "24.04" and os.getuid() == os.geteuid() > 0,
            "Require an unprivileged stock Ubuntu 24.04 x64 runner")
    REQUIRE(len(sys.argv) == 2, "Require exactly one registered disposable fixture")
    lab = Path(sys.argv[1])
    REQUIRE(lab.parent == Path(os.environ["RUNNER_TEMP"]) and lab.name.startswith("chvm-installed-tree-"),
            "Refuse a path outside the known disposable fixture")
    validate_install(lab)


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, ValueError, KeyError) as error:
        print(f"Installed Firefox qualification refused ({type(error).__name__}): {error}", file=sys.stderr)
        sys.exit(1)
