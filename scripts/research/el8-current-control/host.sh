#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
src=$PWD
w=$(mktemp -d "$RUNNER_TEMP/el8-control.XXXXXXXX")
image_job=
trap 'if [[ -n "$image_job" ]]; then kill "$image_job" 2>/dev/null || :; wait "$image_job" 2>/dev/null || :; fi; rm -rf -- "$w"' EXIT
cd "$w"
export GNUPGHOME="$w/gnupg"
mkdir -m 0700 "$GNUPGHOME" rpmdb
image='AlmaLinux-8-GenericCloud-8.10-20261123.x86_64.qcow2'
image_sha='5c3f62b9649fd5649faaaa204c763d0ce671ba7a3012168f73a20df7a219d9c2'
alma='https://repo.almalinux.org/almalinux/8/cloud/x86_64/images'
alma_fp='BC5EDDCADF502C077F1582882AE81E8ACED7258B'
google_fp='EB4C1BFD4F042F6DDDCCEC917721F63BD38B4796'
google_signer='0E225917414670F4442C250DFD533C07C264648F'
google='https://dl.google.com/linux/chrome/rpm/stable/x86_64'
rpm_file='google-chrome-stable-159.0.8154.58-1.x86_64.rpm'
rpm_sha='5396e9c40c5ea4bd2a697833ff54c67f910495d450175798c438e24233985c6e'
down() {
  curl --disable --silent --show-error --fail --location --proto '=https' \
    --proto-redir '=https' --connect-timeout 12 --max-time "$3" --max-filesize "$4" \
    --output "$2" "$1"
}
down "$alma/CHECKSUM" CHECKSUM 18 65536
down "$alma/CHECKSUM.asc" CHECKSUM.asc 18 16384
down https://repo.almalinux.org/almalinux/RPM-GPG-KEY-AlmaLinux alma-key.asc 18 65536
gpg --batch --import alma-key.asc
gpg --batch --no-auto-key-retrieve --status-fd 1 --verify CHECKSUM.asc CHECKSUM >alma-verify
awk -v want="$alma_fp" '$2=="VALIDSIG" && $3==want && $NF==want {n++} END {exit n!=1}' alma-verify
grep -Fx "$image_sha  $image" CHECKSUM >/dev/null
down "$alma/$image" "$image" 240 1807941632 &
image_job=$!
down "https://dl.google.com/linux/linux_signing_key.pub" google-key.asc 18 65536
down "$google/$rpm_file" "$rpm_file" 120 155036305
test "$(stat -c %s "$rpm_file")" = 155036305
printf '%s  %s\n' "$rpm_sha" "$rpm_file" | sha256sum --check -
gpg --batch --no-auto-key-retrieve --import google-key.asc
# Extract only the detached RPM header signature and the bytes it authenticates,
# bounded by the fixed package checksum. rpmkeys independently checks the payload.
python3 - "$rpm_file" <<'PY'
import struct
import sys
with open(sys.argv[1], 'rb') as f:
    rpm = f.read(1 << 20)
assert rpm[:4] == b'\xed\xab\xee\xdb'
o = 96
sig = None
for i in range(2):
    assert rpm[o:o+4] == b'\x8e\xad\xe8\x01'
    n, s = struct.unpack_from('>II', rpm, o+8)
    body = o+16+16*n
    end = body+s
    assert end <= len(rpm)
    if i == 0:
        for j in range(n):
            tag, ty, off, size = struct.unpack_from('>IIII', rpm, o+16+16*j)
            if tag == 268:
                assert sig is None and ty == 7 and off+size <= s
                sig = rpm[body+off:body+off+size]
        assert sig
        with open('chrome-signature', 'xb') as f:
            f.write(sig)
        o = (end+7)&~7
    else:
        with open('chrome-signed-header', 'xb') as f:
            f.write(rpm[o:end])
PY
gpg --batch --no-auto-key-retrieve --status-fd 1 --verify chrome-signature chrome-signed-header >google-verify
awk -v signer="$google_signer" -v main="$google_fp" \
  '$2=="VALIDSIG" && $3==signer && $NF==main {n++} END {exit n!=1}' google-verify
gpg --batch --armor --export "$google_fp" >rpm-authority.asc
rpmkeys --dbpath "$w/rpmdb" --import rpm-authority.asc
rpmkeys --dbpath "$w/rpmdb" --checksig "$rpm_file"
wait "$image_job"
image_job=
test "$(stat -c %s "$image")" = 1807941632
printf '%s  %s\n' "$image_sha" "$image" | sha256sum --check -
chmod 0400 "$image"
qemu-img info --output=json -f qcow2 "$image" | python3 -c '
import json,sys
i=json.load(sys.stdin)
assert i["virtual-size"]==10737418240 and "backing-filename" not in i
'
qemu-img create -q -f qcow2 -F qcow2 -b "$w/$image" overlay.qcow2
python3 - "$src" <<'PY'
import base64
from pathlib import Path
import sys
src = Path(sys.argv[1])
with open('user-data', 'x') as f:
    f.write("#cloud-config\nssh_pwauth: false\ndisable_root: true\nwrite_files:\n")
    for path in ('setup.sh', 'control.sh', 'render.py', 'chvm-control.service'):
        content = base64.b64encode((src / path).read_bytes()).decode()
        f.write("  - path: /opt/chvm-control/" + path + "\n")
        f.write("    permissions: '0644'\n    encoding: b64\n    content: " + content + "\n")
    f.write("runcmd:\n  - [bash, /opt/chvm-control/setup.sh]\n")
Path('meta-data').write_text('instance-id: chvm-el8-current-only\nlocal-hostname: chvm-current-only\n')
PY
genisoimage -quiet -output seed.iso -volid cidata -joliet -rock user-data meta-data
mkdir rpm-input
mv "$rpm_file" rpm-authority.asc rpm-input
genisoimage -quiet -output packages.iso -volid CHVMCONTROL -joliet -rock rpm-input
rm -rf -- rpm-input
printf 'Host capacity and both vendor signatures validated; launching current-control-only guest\n'
run_vm() {
  local stage=$1
  local seconds=$2
  shift 2
  # No QEMU guest agent, VNC, port forwarding, file sharing, host mount or
  # inherited Actions credentials. Standard RPM update is the only online phase.
  local qemu
  qemu=$(command -v qemu-system-x86_64)
  local rc=0
  timeout --kill-after=5s "$seconds" env -i HOME="$w" PATH=/usr/bin:/bin LANG=C \
    "$qemu" -accel tcg,thread=multi -cpu max -m 4096 -smp 2 \
    -display none -monitor none -serial "file:$stage.log" -no-reboot \
    -sandbox on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny \
    -drive file=overlay.qcow2,format=qcow2,if=virtio "$@" || rc=$?
  if [[ -f "$stage.log" ]]; then
    # Serial output is data, never GitHub runner commands.
    tr -cd '\11\12\15\40-\176' <"$stage.log" | tr -d '\r' | tail -n 75 | sed "s/^/guest[$stage]: /"
  fi
  return "$rc"
}
run_vm stage 330s -nic user,model=virtio \
  -drive file=seed.iso,format=raw,media=cdrom,readonly=on \
  -drive file=packages.iso,format=raw,media=cdrom,readonly=on
grep -aFx CHVM_STAGE_OK <(tr -d '\r' <stage.log) >/dev/null
rm -f -- seed.iso packages.iso
run_vm control 265s -nic none
grep -aFx 'CHVM_CONTROL_OK 159.0.8154.58 SECURE_RENDER' <(tr -d '\r' <control.log) >/dev/null
printf 'Current signed Chrome rendered a trusted local page in an offline AlmaLinux 8 guest; historical Chromium was not staged or run.\n'
