"""Probe access to inert history from another non-root account on stock macOS."""
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile

helper = Path(sys.argv[1])
assert os.getuid() != 0 and helper.is_file() and not helper.is_symlink()
record = b"1\tupdate\tok\t100\n"
replacement = b"1\topen\tlaunch-dispatched\t200\n"
other_user_probe = r"""
from pathlib import Path
import errno
import os
import sys

parent = Path(sys.argv[1])
assert os.getuid() != 0 and os.getuid() != parent.stat().st_uid
assert (parent / "public-control").read_bytes() == b"synthetic control\n"
store = parent / "command-diagnostics-macos-v1"
for path, mode in (
    (store, os.O_RDONLY | os.O_DIRECTORY),
    (store / "slot-00", os.O_RDONLY),
    (store / "slot-00", os.O_WRONLY),
    (store / "new-slot", os.O_WRONLY | os.O_CREAT | os.O_EXCL),
):
    try:
        fd = os.open(path, mode, 0o600)
    except PermissionError as exc:
        assert exc.errno in {errno.EACCES, errno.EPERM}
    else:
        os.close(fd)
        raise AssertionError("second non-root account had access")
"""
with tempfile.TemporaryDirectory(prefix="chvm-diagnostics-acl.", dir="/private/tmp") as workspace:
    root = Path(workspace)
    root.chmod(0o711)
    control = root / "public-control"
    control.write_bytes(b"synthetic control\n")
    control.chmod(0o644)
    subprocess.run([helper, "write-v1", root], input=record, env={}, check=True, timeout=2)
    store = root / "command-diagnostics-macos-v1"
    assert stat.S_IMODE(store.stat().st_mode) == 0o700
    assert stat.S_IMODE((store / "slot-00").stat().st_mode) == 0o600
    subprocess.run(
        ["/usr/bin/sudo", "-n", "-u", "nobody", sys.executable, "-c", other_user_probe, root],
        check=True, timeout=10, stdout=subprocess.DEVNULL,
    )
    assert (store / "slot-00").read_bytes() == record and not (store / "new-slot").exists()
    # Exercise replacement as the owner after the second-user refusal.
    for _ in range(15):
        subprocess.run([helper, "write-v1", root], input=record, env={}, check=True, timeout=2)
    subprocess.run([helper, "write-v1", root], input=replacement, env={}, check=True, timeout=2)
    assert subprocess.check_output([helper, "read-v1", root], env={}, timeout=2).splitlines(
        keepends=True
    ) == [replacement] + [record] * 15

print("Installed helper: second non-root user denied across four operations; owner rotation remained intact.")
