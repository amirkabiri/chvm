"""Inert sticky-intent test: no Firefox, uninstall, or crash-durability claim."""
import ctypes
import errno
import fcntl
import os
import select
import stat
import subprocess
import sys
import time

ENV = {"PATH": "", "LC_ALL": "C.UTF-8"}
PYTHON = os.path.realpath(sys.executable)
SCRIPT = os.path.abspath(__file__)
DIR = os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY
READ = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
NEW = os.O_WRONLY | os.O_NOFOLLOW | os.O_CREAT | os.O_EXCL
ABRUPT = 73


def identity(fd):
    item = os.fstat(fd)
    with open(f"/proc/self/fdinfo/{fd}", encoding="ascii") as stream:
        raw = stream.read(4097)
    ids = [int(line.split()[1]) for line in raw.splitlines() if line.startswith("mnt_id:")]
    assert len(raw) <= 4096 and len(ids) == 1 and ids[0] > 0
    return item.st_dev, item.st_ino, ids[0]


def regular(fd, parent):
    item = os.fstat(fd)
    assert stat.S_ISREG(item.st_mode) and item.st_uid == os.geteuid()
    assert stat.S_IMODE(item.st_mode) == 0o600 and item.st_nlink == 1
    key = identity(fd)
    root = identity(parent)
    assert key[0] == root[0] and key[2] == root[2]
    return key


def make(parent, name, data):
    fd = os.open(name, NEW, 0o600, dir_fd=parent)
    try:
        assert regular(fd, parent)
        assert os.write(fd, data) == len(data)
        os.fsync(fd)
    finally:
        os.close(fd)
    os.fsync(parent)


def read(parent, name):
    try:
        fd = os.open(name, READ, dir_fd=parent)
    except FileNotFoundError:
        return None
    try:
        assert regular(fd, parent)
        return os.read(fd, 513)
    finally:
        os.close(fd)


def binding(parent, lease, nonce):
    with open("/proc/sys/kernel/random/boot_id", "rb") as stream:
        boot = stream.read(64).strip().decode("ascii")
    return f"v1:{boot}:{identity(parent)}:{regular(lease, parent)}:{nonce}\n".encode("ascii")


def spawn(role, args, passed, **kwargs):
    return subprocess.Popen([PYTHON, "-I", SCRIPT, role, *map(str, args)],
                            pass_fds=passed, env=ENV, **kwargs)


def get_state(fd):
    out = b""
    end = time.monotonic() + 10
    while not out.endswith(b"\n"):
        remaining = end - time.monotonic()
        assert remaining > 0 and select.select([fd], [], [], remaining)[0], "fixture state timed out"
        byte = os.read(fd, 1)
        assert byte and len(out) < 128
        out += byte
    return out


def worker(check, report, dev, ino):
    for entry in os.listdir("/proc/self/fd"):
        try:
            info = os.fstat(int(entry))
        except OSError as error:
            if error.errno == errno.EBADF:
                continue  # listdir's own, now-closed descriptor
            raise
        assert (info.st_dev, info.st_ino) != (dev, ino), "worker received a lease descriptor"
    os.write(report, f"inert worker:{os.getpid()}\n".encode("ascii"))
    while True:
        value = os.read(check, 1)
        if value == b"q":
            os.write(report, b"worker still alive\n")
        else:
            assert value == b"1"
            return


def supervise(parent, check, report, command, nonce):
    lease = os.open("lease", READ, dir_fd=parent)
    fcntl.flock(lease, fcntl.LOCK_SH | fcntl.LOCK_NB)
    value = binding(parent, lease, nonce)
    assert read(parent, "intent") is None and read(parent, "completed") is None
    make(parent, "intent", value)  # stage the bound record before dispatch
    assert read(parent, "intent") == value
    dev, ino, _ = regular(lease, parent)
    child = spawn("worker", (check, report, dev, ino), (check, report))
    action = os.read(command, 1)
    if action == b"!":
        os._exit(ABRUPT)  # only this inert fixture supervisor exits; no signals
    assert action == b"1"
    assert child.wait(timeout=10) == 0
    make(parent, "completed", value)
    os.write(report, b"supervisor reaped worker and recorded completion\n")
    # Ordinary supervisor exit closes its lease; no explicit unlock.


def preflight(parent, nonce):
    lease = os.open("lease", READ, dir_fd=parent)
    value = binding(parent, lease, nonce)
    fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
    intent, completed = read(parent, "intent"), read(parent, "completed")
    if intent != value or (completed is not None and completed != value):
        result = "refused-unverified-record"
    elif completed is None:
        result = "refused-armed-intent"
    else:
        result = "orderly-control-complete"
    print(f"exclusive-acquired:{result}")


def reap(pid):
    end = time.monotonic() + 10
    while time.monotonic() < end:
        child, status = os.waitpid(pid, os.WNOHANG)
        if child == pid:
            assert os.waitstatus_to_exitcode(status) == 0
            return
        time.sleep(0.01)
    raise AssertionError("inert worker did not exit normally")


def inspect(parent, nonce, expected):
    reader = spawn("preflight", (parent, nonce), (parent,), stdout=subprocess.PIPE)
    output, _ = reader.communicate(timeout=10)
    assert reader.returncode == 0 and output == f"exclusive-acquired:{expected}\n".encode("ascii")


def scenario(root, abrupt):
    name = "abrupt" if abrupt else "orderly"
    os.mkdir(name, 0o700, dir_fd=root)
    parent = os.open(name, DIR, dir_fd=root)
    nonce = int.from_bytes(os.urandom(16), "big")
    make(parent, "lease", b"inert lease\n")
    # Even an absent record for this expected attempt is not completion.
    inspect(parent, nonce, "refused-unverified-record")
    check_r, check_w = os.pipe()
    report_r, report_w = os.pipe()
    command_r, command_w = os.pipe()
    passed = (parent, check_r, report_w, command_r)
    supervisor = spawn("supervisor", (*passed, nonce), passed)
    for fd in (check_r, report_w, command_r):
        os.close(fd)
    try:
        announcement = get_state(report_r)
        assert announcement.startswith(b"inert worker:")
        pid = int(announcement.split(b":", 1)[1])
        armed = read(parent, "intent")
        assert armed is not None and read(parent, "completed") is None
        if abrupt:
            os.write(command_w, b"!")
            assert supervisor.wait(timeout=10) == ABRUPT
            for check in range(2):
                os.write(check_w, b"q")
                assert get_state(report_r) == b"worker still alive\n"
                if check == 0:
                    inspect(parent, nonce, "refused-armed-intent")
            assert read(parent, "completed") is None
            os.write(check_w, b"1")
            reap(pid)
            inspect(parent, nonce, "refused-armed-intent")  # any later silence is not completion
        else:
            os.write(check_w, b"1")
            os.write(command_w, b"1")
            assert get_state(report_r) == b"supervisor reaped worker and recorded completion\n"
            assert supervisor.wait(timeout=10) == 0
            inspect(parent, nonce, "orderly-control-complete")
        inspect(parent, nonce + 1, "refused-unverified-record")
        if abrupt:
            make(parent, "completed", b"malformed test-only completion\n")
            inspect(parent, nonce, "refused-unverified-record")
        assert read(parent, "intent") == armed
    finally:
        for fd in (check_w, report_r, command_w, parent):
            os.close(fd)


def wrong_completion(root):
    """Exact intent plus canonical completion for a different attempt at the same slot."""
    os.mkdir("wrong-completion", 0o700, dir_fd=root)
    parent = os.open("wrong-completion", DIR, dir_fd=root)
    try:
        make(parent, "lease", b"inert lease\n")
        lease = os.open("lease", READ, dir_fd=parent)
        try:
            nonce = int.from_bytes(os.urandom(16), "big")
            intent = binding(parent, lease, nonce)
            completed = binding(parent, lease, nonce ^ 1)
        finally:
            os.close(lease)
        assert intent != completed and intent.rsplit(b":", 1)[0] == completed.rsplit(b":", 1)[0]
        make(parent, "intent", intent)
        make(parent, "completed", completed)
        assert read(parent, "intent") == intent and read(parent, "completed") == completed
        inspect(parent, nonce, "refused-unverified-record")
        assert read(parent, "intent") == intent and read(parent, "completed") == completed
    finally:
        os.close(parent)


def run(path):
    root = os.open(path, DIR)
    item = os.fstat(root)
    assert item.st_uid == os.geteuid() != 0 and stat.S_IMODE(item.st_mode) == 0o700
    assert os.listdir(root) == []
    mount = identity(root)[2]
    with open("/proc/self/mountinfo", encoding="ascii") as stream:
        kinds = [line.split(" - ", 1)[1].split()[0] for line in stream if int(line.split()[0]) == mount]
    assert kinds == ["ext4"], "fixture must be on qualified local ext4"
    # Reap only our normally exiting fixtures, including the orphaned worker.
    assert ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) == 0
    try:
        scenario(root, abrupt=True)
        scenario(root, abrupt=False)
        wrong_completion(root)
    finally:
        os.close(root)
    print("EXT4_INTENT_PROOF: abrupt supervisor exit; worker alive on both sides of preflight; "
          "free exclusive lease still refused; orderly completion distinguished; absent, malformed or mismatched evidence refused; wrong-attempt completion unchanged and refused")


if __name__ == "__main__":
    assert os.uname().sysname == "Linux" and os.uname().machine == "x86_64"
    assert os.geteuid() != 0 and os.environ == ENV and os.path.isabs(PYTHON)
    role, *args = sys.argv[1:]
    if role == "run":
        run(*args)
    else:
        {"worker": worker, "supervisor": supervise, "preflight": preflight}[role](*map(int, args))
