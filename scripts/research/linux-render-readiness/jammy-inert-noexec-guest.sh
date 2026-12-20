#!/usr/bin/env bash
# Synthetic fixed fixture. Run only as root in the #598 disposable guest.
set -euo pipefail
umask 077
phase=$1
case "$phase" in
  stage) opts=rw,nodev,nosuid,noexec ;;
  replay) opts=ro,noload,nodev,nosuid,noexec ;;
  *) exit 2 ;;
esac
step=stock-tools
mounted=no
trap 'code=$?; if [[ "$mounted" = yes ]]; then umount -- "$mountpoint" || true; fi
      if [[ "$code" -ne 0 ]]; then printf "\nCHVM_INERT_NOEXEC_STOP role=%s step=%s\n" "$phase" "$step" >/dev/ttyS0; fi' EXIT
test "$(id -u)" = 0
test "$(uname -m)" = x86_64
. /etc/os-release
test "$ID $VERSION_ID" = 'ubuntu 22.04'
test "$(uname -r)" = 5.15.0-208-generic
test "$(cat /sys/module/apparmor/parameters/enabled)" = Y
test "$(ls -1 /sys/class/net)" = lo
test -z "$(/usr/sbin/ip -4 route show default)"
test -z "$(/usr/sbin/ip -6 route show default)"
device=/dev/disk/by-id/virtio-chvm-inert-stage
uuid=4a32255b-8b4f-4c8e-9d8f-3eaf0d033e2e
mountpoint=/mnt/chvm-inert-stage
for program in blkid blockdev findmnt lsblk mount umount install runuser groupadd useradd; do
  command -v "$program" >/dev/null
done
test -x /usr/bin/python3
if getent passwd chvmstage || getent group chvmstage; then exit 1; fi
groupadd --gid 1750 chvmstage
useradd --uid 1750 --gid 1750 --no-create-home --shell /usr/sbin/nologin chvmstage
uid="$(id -u chvmstage)"
gid="$(id -g chvmstage)"
test "$uid" -ne 0
test "$gid" -ne 0
step=device
test -b "$device"
test "$(blockdev --getsize64 "$device")" = 134217728
test "$(blkid -p -s TYPE -o value "$device")" = ext4
test "$(blkid -p -s UUID -o value "$device")" = "$uuid"
test -z "$(lsblk -nr -o MOUNTPOINT "$device" | tr -d '[:space:]')"
if [[ "$phase" = replay ]]; then test "$(blockdev --getro "$device")" = 1; fi
step=mount
mkdir -m 0700 "$mountpoint"
mount -t ext4 -o "$opts" "$device" "$mountpoint"
mounted=yes
test "$(stat -c %d "$mountpoint")" != "$(stat -c %d /)"
test "$(findmnt -nr --mountpoint "$mountpoint" -o FSTYPE)" = ext4
actual="$(findmnt -nr --mountpoint "$mountpoint" -o VFS-OPTIONS)"
for flag in noexec nosuid nodev; do [[ ",$actual," == *",$flag,"* ]]; done
if [[ "$phase" = stage ]]; then
  install -d -m 0700 -o "$uid" -g "$gid" "$mountpoint/home with spaces"
else
  [[ ",$actual," == *,ro,* ]]
fi
step=fixture
runuser -u chvmstage -- /usr/bin/env -i PATH=/usr/bin:/bin LANG=C.UTF-8 \
  /usr/bin/python3 -I - "$phase" "$mountpoint/home with spaces" <<'PY'
import errno, hashlib, json, os, stat, subprocess, sys, tempfile
from pathlib import Path

phase, directory = sys.argv[1:]
home = Path(directory)
uid = os.getuid()
assert uid == os.geteuid() != 0
assert home.resolve(strict=True) == home
st = home.lstat()
assert stat.S_ISDIR(st.st_mode) and stat.S_IMODE(st.st_mode) == 0o700 and st.st_uid == uid
# Intentionally inert executable, not an old executable or a fake product receipt.
payload = b"#!/bin/false\n"
digest = hashlib.sha256(payload).hexdigest()
location = home / "inert-installed"
expected_receipt = (json.dumps({"schema": "inert-stage/1", "file": "dummy", "sha256": digest},
                               sort_keys=True, separators=(",", ":")) + "\n").encode()
if phase == "stage":
    fd = os.open(home, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.mkdir(location.name, mode=0o700, dir_fd=fd)
        # A repeated destination must be refused without replacement.
        try:
            os.mkdir(location.name, mode=0o700, dir_fd=fd)
        except FileExistsError:
            pass
        else:
            raise AssertionError("existing destination unexpectedly accepted")
        staged = Path(tempfile.mkdtemp(prefix=".inert-stage-", dir=home))
        for name, data, mode in [("dummy", payload, 0o500), ("inert-tree-receipt.json", expected_receipt, 0o400)]:
            with os.fdopen(os.open(staged / name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode), "wb") as out:
                out.write(data)
                out.flush()
                os.fsync(out.fileno())
            os.rename(staged / name, location / name)
        staged.rmdir()
        installed_fd = os.open(location, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(installed_fd)
            os.fsync(fd)
        finally:
            os.close(installed_fd)
    finally:
        os.close(fd)
dummy = location / "dummy"
receipt = location / "inert-tree-receipt.json"
assert {x.name for x in location.iterdir()} == {dummy.name, receipt.name}
for candidate, mode, expected in [(dummy, 0o500, payload), (receipt, 0o400, expected_receipt)]:
    with os.fdopen(os.open(candidate, os.O_RDONLY | os.O_NOFOLLOW), "rb") as stream:
        s = os.fstat(stream.fileno())
        assert stat.S_ISREG(s.st_mode) and stat.S_IMODE(s.st_mode) == mode
        assert s.st_uid == uid and s.st_nlink == 1 and s.st_dev == st.st_dev
        assert stream.read(4096) == expected
try:
    subprocess.run([str(dummy)], check=False, timeout=2)
except OSError as exc:
    assert exc.errno == errno.EACCES
else:
    raise AssertionError("noexec did not deny the inert direct launch")
if phase == "replay":
    try:
        (home / "mutation-canary").mkdir()
    except OSError as exc:
        assert exc.errno == errno.EROFS
    else:
        raise AssertionError("replay accepted a mutation")
assert not (home / "mutation-canary").exists()
PY
umount -- "$mountpoint"
mounted=no
trap - EXIT
printf '\nCHVM_INERT_NOEXEC_PASS role=%s kernel=5.15.0-208-generic\n' "$phase" >/dev/ttyS0
