"""Native observation of an inert Firefox-shaped receipt; never removes files."""

import json
import os
import platform
import re
import stat
import tempfile
from contextlib import ExitStack
from pathlib import Path

DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
FILE_FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
RECEIPT_NAME = "verified-artifact.json"
RECEIPT = (
    b'{"schemaVersion":1,"provider":"firefox-mozilla","version":"153.9.0esr",'
    b'"buildId":"20261202012535","platform":"linux64","locale":"en-US",'
    b'"sha256":"59d3245692ab4522bac50a8fe06d55e5783f95fe0bae9416bc93b113d3d8bc99"}'
)
TARGET = ("providers", "firefox-mozilla", "linux64", "153.9.0esr")
ABSENT_CASE = "empty-inert-case"


def require(check, message):
    if not check:
        raise RuntimeError(message)


def seed_fixture():
    # The runner will dispose of its own scratch VM; this script never cleans,
    # renames, or deletes any fixture object after creation.
    root = Path(tempfile.mkdtemp(prefix="chvm-held-receipt-", dir=os.environ["RUNNER_TEMP"]))
    current = root
    for part in TARGET:
        current /= part
        current.mkdir(mode=0o700)
    (current.parent / ABSENT_CASE).mkdir(mode=0o700)
    receipt = os.open(
        current / RECEIPT_NAME,
        os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC,
        0o400,
    )
    try:
        require(os.write(receipt, RECEIPT) == len(RECEIPT), "Short fixture seed")
    finally:
        os.close(receipt)
    return root


def hold(stack, path, flags, parent=None):
    fd = os.open(path, flags, dir_fd=parent)
    stack.callback(os.close, fd)
    return fd


def mount_id(fd):
    # fs identity is attached to this live descriptor, not a path to the file.
    info_fd = os.open("/proc/self/fdinfo/" + str(fd), FILE_FLAGS)
    with os.fdopen(info_fd, "rb") as info:
        data = info.read(4097)
    require(0 < len(data) <= 4096, "Unexpected fdinfo length")
    found = re.findall(rb"(?m)^mnt_id:[ \t]+([1-9][0-9]*)$", data)
    require(len(found) == 1, "Missing or ambiguous kernel mount ID")
    return int(found[0])


def filesystem(mount):
    with open("/proc/self/mountinfo", "rb") as stream:
        data = stream.read(1_048_577)
    require(0 < len(data) <= 1_048_576, "Unexpected kernel mount-table length")
    key = str(mount).encode("ascii") + b" "
    rows = [line for line in data.splitlines() if line.startswith(key)]
    require(len(rows) == 1, "Unknown kernel mount ID")
    left, sep, right = rows[0].partition(b" - ")
    kind = right.split(maxsplit=1)[0] if sep else b""
    require(bool(left) and bool(re.fullmatch(rb"[a-zA-Z0-9_]+", kind)), "Unknown filesystem label")
    return kind.decode("ascii")


def observed(fd, uid, is_file):
    info = os.fstat(fd)
    mode = stat.S_IMODE(info.st_mode)
    require(info.st_uid == uid, "Fixture is not owned by effective user")
    if is_file:
        require(
            stat.S_ISREG(info.st_mode) and mode == 0o400 and info.st_nlink == 1
            and info.st_size == len(RECEIPT),
            "Unexpected held receipt type, size, mode, or link count",
        )
    else:
        require(stat.S_ISDIR(info.st_mode) and mode == 0o700, "Unsafe held fixture directory")
    return (info.st_dev, info.st_ino, info.st_ctime_ns, info.st_mode, mount_id(fd))


def inspect_receipt(target_fd, uid):
    with ExitStack() as stack:
        receipt_fd = hold(stack, RECEIPT_NAME, FILE_FLAGS, target_fd)
        before = observed(receipt_fd, uid, True)
        require(os.pread(receipt_fd, len(RECEIPT) + 1, 0) == RECEIPT, "Receipt bytes differ")
        require(observed(receipt_fd, uid, True) == before, "Held receipt identity changed")
        return before


def main():
    uid = os.geteuid()
    require(os.getuid() == uid and uid > 0, "Require unprivileged fixture owner")
    require(platform.machine() == "x86_64", "Require native x86-64 host")
    require(platform.freedesktop_os_release().get("VERSION_ID") == "24.04", "Require Ubuntu 24.04")
    os.umask(0o077)
    root = seed_fixture()

    with ExitStack() as stack:
        fds = [hold(stack, root, DIR_FLAGS)]
        # From here onward no actual fixture pathname is reconstructed. The
        # only entry names are fixed components relative to held descriptors.
        for part in TARGET:
            fds.append(hold(stack, part, DIR_FLAGS, fds[-1]))
        prior = [observed(fd, uid, False) for fd in fds]
        receipt = inspect_receipt(fds[-1], uid)
        absent = hold(stack, ABSENT_CASE, DIR_FLAGS, fds[-2])
        empty = observed(absent, uid, False)
        try:
            inspect_receipt(absent, uid)
        except FileNotFoundError:
            require(os.listdir(absent) == [], "The absent receipt case acquired an entry")
            require(observed(absent, uid, False) == empty, "Absent fixture identity changed")
        else:
            raise RuntimeError("An absent receipt produced evidence")

        mount = prior[0][-1]
        require(all(item[0] == prior[0][0] and item[-1] == mount
                    for item in [*prior, receipt, empty]), "Held objects cross a device or mount")
        require([observed(fd, uid, False) for fd in fds] == prior, "Held directory identity changed")
        print(json.dumps({
            "fixture": "read-only held Firefox-shaped receipt",
            "receiptBytesMatched": True,
            "receiptOwnedRegularMode0400SingleLink": True,
            "heldIdentitiesStable": True,
            "directoryMode0700Owned": True,
            "absentReceiptRefusedWithoutWrite": True,
            "sameKernelMountId": mount,
            "observedFilesystem": filesystem(mount),
        }, sort_keys=True))


if __name__ == "__main__":
    main()
