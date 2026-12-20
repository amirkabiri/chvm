#!/usr/bin/env bash
# Install and locate only. This role must remain dormant until host admission:
# complete same-run maintained control proof and immutable toolchain and package.
set -euo pipefail
umask 077
test "$#" = 3
phase=$3
case "$phase" in cold) mode=noexec ;; replay) mode=exec ;; *) exit 2 ;; esac
digest=$1
[[ "$digest" =~ ^[a-f0-9]{64}$ ]]
test "$(id -u)" = 0
test "$(uname -m)" = x86_64
. /etc/os-release
test "$ID $VERSION_ID" = 'ubuntu 22.04'
[[ "$2" =~ ^5\.15\.0-[0-9]+-generic$ ]]
test "$(uname -r)" = "$2"
test "$(cat /sys/module/apparmor/parameters/enabled)" = Y
test -z "${DISPLAY-}${XAUTHORITY-}${WAYLAND_DISPLAY-}"
if [[ "$phase" = replay ]]; then
  test "$(ls -1 /sys/class/net)" = lo
  test -z "$(/usr/sbin/ip -4 route show default)"
  test -z "$(/usr/sbin/ip -6 route show default)"
fi

# Fixed separate volume; no caller-supplied block path, wrappers or proxy.
disk=/dev/disk/by-id/virtio-chvm-packed-stage
input=/mnt/chvm-cold-input
volume=/mnt/chvm-packed-data
consumer=/var/lib/chvm-packed-cold
tool=/opt/chvm-verified-node-22.24.0
observer=/var/lib/chvm-packed-m93-cold-guest.py
test -b "$disk"
test "$(blockdev --getsize64 "$disk")" = 2147483648
test "$(blkid -p -s TYPE -o value "$disk")" = ext4
test "$(blkid -p -s UUID -o value "$disk")" = 1018d4ab-074a-43ac-a508-9f63ca9f0b43
test -z "$(lsblk -nr -o MOUNTPOINT "$disk" | tr -d '[:space:]')"
test "$(id -u chvmstage)" = 1750
test "$(id -g chvmstage)" = 1750
test "$(realpath -- "$observer")" = "$observer"
test "$(stat -c %u "$observer")" = 0
test ! -e "$tool"
mkdir -m 0700 -- "$volume"
mkdir -m 0755 -- "$input" "$consumer"
stage_mounted=no
input_mounted=no
trap 'if [[ "$stage_mounted" = yes ]]; then umount -- "$volume" || true; fi
      if [[ "$input_mounted" = yes ]]; then umount -- "$input" || true; fi' EXIT
mount -t ext4 -o "rw,nodev,nosuid,$mode" "$disk" "$volume"
stage_mounted=yes
mount -t iso9660 -o ro,nodev,nosuid,noexec /dev/sr0 "$input"
input_mounted=yes
test "$(findmnt -nr --mountpoint "$volume" -o FSTYPE)" = ext4
test "$(findmnt -nr --mountpoint "$input" -o FSTYPE)" = iso9660
stage_opts="$(findmnt -nr --mountpoint "$volume" -o VFS-OPTIONS)"
input_opts="$(findmnt -nr --mountpoint "$input" -o VFS-OPTIONS)"
for flag in rw nosuid nodev; do [[ ",$stage_opts," == *",$flag,"* ]]; done
if [[ "$phase" = cold ]]; then
  [[ ",$stage_opts," == *,noexec,* ]]
else
  [[ ",$stage_opts," != *,noexec,* ]]
fi
for flag in ro noexec nosuid nodev; do [[ ",$input_opts," == *",$flag,"* ]]; done
if [[ "$phase" = replay ]]; then
  printf '\nCHVM_PACKED_REPLAY_PHASE cow-and-media-mounted\n' >/dev/ttyS0
fi
test "$(ls -A "$input")" = "$(printf '%s\n' chvm.tgz node.tar.xz)"
test "$(stat -c %s "$input/node.tar.xz")" = 31188248
printf '%s  %s\n' d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2 "$input/node.tar.xz" | sha256sum --strict -c -
mkdir -m 0755 "$tool"
(umask 022; tar --extract --xz --file "$input/node.tar.xz" --strip-components=1 \
  --no-same-owner --no-same-permissions -C "$tool")
for path in "$tool" "$tool/bin/node" "$tool/lib/node_modules/npm/bin/npm-cli.js"; do
  test "$(realpath -- "$path")" = "$path"
  test "$(stat -c %u "$path")" = 0
done
test "$(stat -c %d "$volume")" != "$(stat -c %d "$consumer")"
install -d -m 0700 -o chvmstage -g chvmstage "$consumer/consumer"
if [[ "$phase" = cold ]]; then
  install -d -m 0700 -o chvmstage -g chvmstage "$volume/home with spaces"
else
  test "$(realpath -- "$volume/home with spaces")" = "$volume/home with spaces"
  test "$(stat -c %u:%a "$volume/home with spaces")" = '1750:700'
fi
if [[ "$phase" = replay ]]; then
  printf '\nCHVM_PACKED_REPLAY_PHASE offline-tool-entry\n' >/dev/ttyS0
fi
runuser -u chvmstage -- /usr/bin/env -i HOME="$consumer/consumer" PATH=/usr/bin:/bin LANG=C.UTF-8 \
  /usr/bin/python3 -I - "$phase" "$digest" <"$observer"
if [[ "$phase" = replay ]]; then
  # Keep the root of the replay COW volume unwritable to chvmstage. Only
  # provision the exact sibling used for the occupied-destination refusal.
  test "$(stat -c %u "$volume")" = 0
  volume_mode="$(stat -c %a "$volume")"
  [[ "$volume_mode" =~ ^[0-7]{3,4}$ ]]
  (( (8#$volume_mode & 8#022) == 0 ))
  occupied="$volume/occupied-preview"
  mkdir -m 0700 -- "$occupied"
  chown --no-dereference 1750:1750 "$occupied"
  test "$(realpath -- "$occupied")" = "$occupied"
  test "$(stat -c %u:%g:%a "$occupied")" = '1750:1750:700'
  test "$(stat -c %d "$occupied")" = "$(stat -c %d "$volume/home with spaces")"
  umount -- "$input"
  input_mounted=no
  trap - EXIT
  exit 0 # The no-NIC GUI guest owns retirement of its writable COW mount.
fi
sync -f "$volume"
umount -- "$volume"
stage_mounted=no
umount -- "$input"
input_mounted=no
trap - EXIT
printf '\nCHVM_PACKED_COLD_STAGE_PASS revision=888991 tar_sha256=%s\n' "$digest" >/dev/ttyS0
