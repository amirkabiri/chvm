"""Private #484 fixture only. Never imports the CLI or touches a browser."""
import errno
import fcntl
import hashlib
import io
import os
import stat
import struct
import sys
import tarfile
import tempfile
from pathlib import Path

MEMBER = "package/bin/inert-linux-x64"
NAME = "installed"
MARKER = b"chvm inert installed helper\n"
MAX_ELF = 65536
MODE = 0o500
# The enable ioctl requires DAC write access but no open writable descriptor.
INSTALL_MODE = 0o700
# Linux UAPI linux/fsverity.h; this harness only runs on Linux x86-64.
ENABLE = 0x40806685
MEASURE = 0xC0046686


class Refused(Exception):
    pass


def require(ok, reason):
    if not ok:
        raise Refused(reason)


def digest(kind, data):
    return hashlib.new(kind, data).hexdigest()


def archive(payload, entries=((MEMBER, tarfile.REGTYPE),)):
    output = io.BytesIO()
    with tarfile.open(fileobj=output, mode="w", format=tarfile.USTAR_FORMAT) as writer:
        for name, kind in entries:
            member = tarfile.TarInfo(name)
            member.mode = MODE
            member.type = kind
            member.size = len(payload) if kind == tarfile.REGTYPE else 0
            writer.addfile(member, io.BytesIO(payload) if member.size else None)
    return output.getvalue()


def admitted_payload(blob, outer, member):
    require(len(blob) <= MAX_ELF + 20480 and digest("sha512", blob) == outer, "archive digest")
    with tarfile.open(fileobj=io.BytesIO(blob), mode="r:") as reader:
        members = reader.getmembers()
        require(len(members) == 1, "member count")
        row = members[0]
        require(row.name == MEMBER and row.type == tarfile.REGTYPE and row.mode == MODE
                and 64 <= row.size <= MAX_ELF, "member metadata")
        payload = reader.extractfile(row).read(MAX_ELF + 1)
    require(len(payload) == row.size and digest("sha256", payload) == member, "member digest")
    require(payload[:7] == b"\x7fELF\x02\x01\x01"
            and struct.unpack_from("<HH", payload, 16) in [(2, 62), (3, 62)], "ELF ABI")
    # This is a private canonical format, not a general-purpose tar consumer.
    require(blob == archive(payload), "noncanonical tar")
    return payload


def install(parent, name, payload):
    with os.fdopen(os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                           INSTALL_MODE, dir_fd=parent), "wb") as file:
        file.write(payload)
        file.flush()
        os.fsync(file.fileno())


def opened(parent, name):
    return os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)


def identity(fd):
    info = os.fstat(fd)
    require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
            and info.st_nlink == 1 and stat.S_IMODE(info.st_mode) == INSTALL_MODE, "installed metadata")
    return info.st_dev, info.st_ino, info.st_size


def checked_open(parent, name, expected, member):
    try:
        fd = opened(parent, name)
    except OSError as error:
        raise Refused("no-follow open") from error
    try:
        require(identity(fd) == expected, "installed object identity")
        require(digest("sha256", os.pread(fd, MAX_ELF + 1, 0)) == member, "installed bytes")
        return fd
    except BaseException:
        os.close(fd)
        raise


def verity(fd):
    fcntl.ioctl(fd, ENABLE, struct.pack("<IIIIQIIQ11Q", 1, 1, 4096, 0, 0, 0, 0, 0, *([0] * 11)))
    return measure(fd)


def measure(fd):
    buffer = bytearray(struct.pack("<HH", 0, 64) + bytes(64))
    fcntl.ioctl(fd, MEASURE, buffer)
    require(struct.unpack_from("<HH", buffer) == (1, 32), "verity digest metadata")
    return bytes(buffer[4:36])


def execute_held(fd):
    reading, writing = os.pipe()
    pid = os.fork()
    if pid == 0:
        try:
            os.dup2(writing, 1)
            os.close(reading)
            os.close(writing)
            os.execve(fd, ["inert-linux-x64"], {})
        finally:
            os._exit(125)
    os.close(writing)
    with os.fdopen(reading, "rb") as pipe:
        output = pipe.read(len(MARKER) + 1)
    _, status = os.waitpid(pid, 0)
    require(status == 0 and output == MARKER, "fixed ELF marker")


def refuses(fn, reason):
    try:
        fn()
    except Refused as error:
        require(str(error) == reason, "wrong refusal")
        return
    raise Refused("expected refusal")


def run(helper, hash_pin, scratch):
    require(os.geteuid() != 0 and sys.platform == "linux" and os.uname().machine == "x86_64",
            "non-root Linux x86-64 required")
    require(os.execve in os.supports_fd, "fd execution unavailable")
    data = Path(helper).read_bytes()
    require(64 <= len(data) <= MAX_ELF and digest("sha256", data) == hash_pin, "build input")
    blob = archive(data)
    outer = digest("sha512", blob)
    with tempfile.TemporaryDirectory(dir=scratch, prefix="private-fixture-") as tmp:
        base = Path(tmp)
        sealed = base / "private-test.tar"
        sealed.write_bytes(blob)
        payload = admitted_payload(sealed.read_bytes(), outer, hash_pin)
        tampered = blob[:1024] + bytes([blob[1024] ^ 1]) + blob[1025:]
        refuses(lambda: admitted_payload(tampered, outer, hash_pin), "archive digest")
        changed = archive(bytes([data[0] ^ 1]) + data[1:])
        refuses(lambda: admitted_payload(changed, digest("sha512", changed), hash_pin), "member digest")
        duplicate = archive(data, ((MEMBER, tarfile.REGTYPE),) * 2)
        refuses(lambda: admitted_payload(duplicate, digest("sha512", duplicate), hash_pin), "member count")
        link_archive = archive(data, ((MEMBER, tarfile.SYMTYPE),))
        refuses(lambda: admitted_payload(link_archive, digest("sha512", link_archive), hash_pin), "member metadata")
        parent = os.open(tmp, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            install(parent, NAME, payload)
            install(parent, "byte-identical", payload)
            original = opened(parent, NAME)
            try:
                expected = identity(original)
                os.rename(NAME, "saved-original", src_dir_fd=parent, dst_dir_fd=parent)
                os.rename("byte-identical", NAME, src_dir_fd=parent, dst_dir_fd=parent)
                refuses(lambda: checked_open(parent, NAME, expected, hash_pin), "installed object identity")
                os.rename(NAME, "byte-identical", src_dir_fd=parent, dst_dir_fd=parent)
                os.symlink("saved-original", NAME, dir_fd=parent)
                refuses(lambda: checked_open(parent, NAME, expected, hash_pin), "no-follow open")
                os.unlink(NAME, dir_fd=parent)  # Only this synthetic symlink in the fresh fixture.
                os.rename("saved-original", NAME, src_dir_fd=parent, dst_dir_fd=parent)
                held = checked_open(parent, NAME, expected, hash_pin)
                try:
                    print("Private tar and same-byte replacement/symlink refusals passed", flush=True)
                    try:
                        enforced = verity(held)
                    except OSError as error:
                        if error.errno not in (errno.ENOTTY, errno.EOPNOTSUPP, errno.ENOSYS):
                            raise
                        print(f"Installed-object immutability unavailable (errno {error.errno}); no dispatch")
                        return 77
                    require(identity(held) == expected and measure(held) == enforced
                            and digest("sha256", os.pread(held, MAX_ELF + 1, 0)) == hash_pin,
                            "immutable installed identity or bytes")
                    try:
                        writable = os.open(NAME, os.O_WRONLY | os.O_NOFOLLOW, dir_fd=parent)
                    except OSError as error:
                        require(error.errno == errno.EPERM, "unexpected write-open result")
                    else:
                        os.close(writable)
                        raise Refused("verity allowed write open")
                    execute_held(held)
                    print("Executed the held fs-verity installed inode; no browser or production package")
                finally:
                    os.close(held)
            finally:
                os.close(original)
        finally:
            os.close(parent)
    return 0


if __name__ == "__main__":
    sys.exit(run(*sys.argv[1:]))
