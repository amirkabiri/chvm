"""Inert Linux flock lifetime fixture; not a Gecko or product-helper test."""
import ctypes
import errno
import fcntl
import os
import select
import stat
import subprocess
import sys
import time

PYTHON = os.path.realpath(sys.executable)
SCRIPT = os.path.abspath(__file__)
ENV = {"PATH": "", "LC_ALL": "C.UTF-8"}
OPEN = os.O_RDWR | os.O_CLOEXEC | os.O_NOFOLLOW
MARKER = b"chvm inert use lease\n"


def mount_id(fd):
    with open(f"/proc/self/fdinfo/{fd}", encoding="ascii") as stream:
        lines = stream.read(4097)
    ids = [int(row.split()[1]) for row in lines.splitlines() if row.startswith("mnt_id:")]
    assert len(lines) <= 4096 and len(ids) == 1 and ids[0] > 0
    return ids[0]


def identity(fd):
    item = os.fstat(fd)
    return item.st_dev, item.st_ino, mount_id(fd)


def lease_identity(fd, parent):
    item = os.fstat(fd)
    assert stat.S_ISREG(item.st_mode) and item.st_uid == os.geteuid()
    assert stat.S_IMODE(item.st_mode) == 0o600 and item.st_nlink == 1
    assert item.st_size == len(MARKER) and os.pread(fd, len(MARKER), 0) == MARKER
    key = identity(fd)
    assert key[0] == os.fstat(parent).st_dev and key[2] == mount_id(parent)
    return key


def lock(fd, mode):
    try:
        fcntl.flock(fd, mode | fcntl.LOCK_NB)
    except BlockingIOError:
        return "busy"
    return "acquired"


def spawn(role, values, descriptors, **kwargs):
    return subprocess.Popen(
        [PYTHON, "-I", SCRIPT, role, *map(str, values)],
        pass_fds=descriptors, env=ENV, **kwargs
    )


def state(fd):
    data = b""
    end = time.monotonic() + 10
    while not data.endswith(b"\n"):
        remaining = end - time.monotonic()
        assert remaining > 0 and select.select([fd], [], [], remaining)[0], "state timed out"
        byte = os.read(fd, 1)
        assert byte and len(data) < 128, "invalid state message"
        data += byte
    return data


def reap(pid):
    end = time.monotonic() + 10
    while time.monotonic() < end:
        child, status = os.waitpid(pid, os.WNOHANG)
        if child == pid:
            assert os.waitstatus_to_exitcode(status) == 0
            return
        time.sleep(0.01)
    raise AssertionError("supervisor did not exit normally")


def worker(finish, report, *expected):
    for entry in os.listdir("/proc/self/fd"):
        try:
            item = os.fstat(int(entry))
        except OSError as error:
            if error.errno == errno.EBADF:  # the directory-listing descriptor was already closed
                continue
            raise
        assert (item.st_dev, item.st_ino) != expected[:2], "worker received the lease"
    os.write(report, b"worker alive, no lease\n")
    assert os.read(finish, 1) == b"1"


def supervise(lease, parent, worker_finish, supervisor_finish, report, *expected):
    assert lease_identity(lease, parent) == expected
    assert spawn("worker", (worker_finish, report, *expected), (worker_finish, report)).wait(timeout=10) == 0
    os.write(report, b"worker reaped, supervisor retained lease\n")
    assert os.read(supervisor_finish, 1) == b"1"
    # Ordinary exit closes the last shared reference; no alias calls LOCK_UN.


def launch(lease, parent, worker_finish, supervisor_finish, report, *expected):
    assert lease_identity(lease, parent) == expected
    assert lock(lease, fcntl.LOCK_SH) == "acquired"
    passed = (lease, parent, worker_finish, supervisor_finish, report)
    supervisor = spawn("supervisor", (*passed, *expected), passed)
    os.write(report, f"supervisor:{supervisor.pid}\n".encode("ascii"))


def probe(parent, slot, mode, *expected):
    opened = os.open("lease" if slot == 0 else "other", OPEN, dir_fd=parent)
    try:
        if lease_identity(opened, parent) != expected:
            print("different-object-before-lock")
        else:
            print(lock(opened, mode))
    finally:
        os.close(opened)


def run(root):
    parent = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    item = os.fstat(parent)
    assert item.st_uid == os.geteuid() != 0 and stat.S_IMODE(item.st_mode) == 0o700
    assert os.listdir(parent) == []
    with open("/proc/self/mountinfo", encoding="ascii") as stream:
        root_mount = mount_id(parent)
        kinds = [line.split(" - ", 1)[1].split()[0] for line in stream
                 if int(line.split()[0]) == root_mount]
    assert kinds == ["ext4"], "fixture must be on qualified local ext4"
    libc = ctypes.CDLL(None, use_errno=True)
    pr_set_child_subreaper = 36  # Linux prctl(2): reap our normally exiting inert descendant
    assert libc.prctl(pr_set_child_subreaper, 1, 0, 0, 0) == 0, ctypes.get_errno()
    lease = os.open("lease", OPEN | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=parent)
    other = os.open("other", OPEN | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=parent)
    for fd in (lease, other):
        assert os.write(fd, MARKER) == len(MARKER)
    expected = lease_identity(lease, parent)
    assert lease_identity(other, parent) != expected
    os.close(other)

    def compete(mode, want, slot=0):
        proc = spawn("probe", (parent, slot, mode, *expected), (parent,), stdout=subprocess.PIPE)
        output, _ = proc.communicate(timeout=10)
        assert proc.returncode == 0 and output == f"{want}\n".encode("ascii")

    try:
        compete(fcntl.LOCK_EX, "different-object-before-lock", slot=1)
        assert lock(lease, fcntl.LOCK_EX) == "acquired"
        compete(fcntl.LOCK_SH, "busy")
        fcntl.flock(lease, fcntl.LOCK_UN)  # clear the intentional setup contention
        compete(fcntl.LOCK_SH, "acquired")

        worker_r, worker_w = os.pipe()
        supervisor_r, supervisor_w = os.pipe()
        state_r, state_w = os.pipe()
        passed = (lease, parent, worker_r, supervisor_r, state_w)
        launcher = spawn("launcher", (*passed, *expected), passed)
        for fd in (lease, worker_r, supervisor_r, state_w):
            os.close(fd)
        lease = None  # controller holds no lease alias during either contested probe
        try:
            assert launcher.wait(timeout=10) == 0
            announced = (state(state_r), state(state_r))
            pid, = [int(value.split(b":", 1)[1]) for value in announced if value.startswith(b"supervisor:")]
            assert b"worker alive, no lease\n" in announced
            compete(fcntl.LOCK_EX, "busy")
            os.write(worker_w, b"1")
            assert state(state_r) == b"worker reaped, supervisor retained lease\n"
            compete(fcntl.LOCK_EX, "busy")
            os.write(supervisor_w, b"1")
            reap(pid)
            compete(fcntl.LOCK_EX, "acquired")
        finally:
            for fd in (worker_w, supervisor_w, state_r):
                os.close(fd)
    finally:
        if lease is not None:
            os.close(lease)
        os.close(parent)
    print("EXT4_LEASE_PROOF: wrong-object refused; exclusive blocks shared; launcher exited; "
          "worker held no lease; exclusive blocked while worker alive and after reap; "
          "exclusive acquired after supervisor exit")


if __name__ == "__main__":
    assert os.uname().sysname == "Linux" and os.uname().machine == "x86_64"
    assert os.geteuid() != 0 and os.environ == ENV and os.path.isabs(PYTHON)
    role, *args = sys.argv[1:]
    if role == "run":
        run(*args)
    else:
        {"worker": worker, "supervisor": supervise, "launcher": launch, "probe": probe}[role](*map(int, args))
