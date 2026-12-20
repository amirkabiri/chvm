#!/usr/bin/env bash
# This shell never sources or calls the browser workflow.
set -euo pipefail
umask 077
test "$(id -u)" -ne 0
test "$(uname -m)" = x86_64
fixture="$(realpath -- "$1")"
test -f "$fixture"
work="$(mktemp -d "$RUNNER_TEMP/chvm-inert-jammy.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
cd "$work"
base=https://cloud-images.ubuntu.com/releases/jammy/release-20261213
image=ubuntu-22.04-server-cloudimg-amd64.img
image_sha=3b788f8261b332ecda073aae2d3eed458b54a824479c045a4902bc4861932143
signer=D2EB44626FDDC30B513D5BB71A5D6C4C7DB87C81
fetch() {
  local limit=$1 file=$2
  curl --proto '=https' --tlsv1.2 --fail --silent --show-error --max-time 220 \
    --max-filesize "$limit" -o "$file" "$base/$file"
}
fetch 100000 SHA256SUMS
fetch 20000 SHA256SUMS.gpg
gpgv --keyring /usr/share/keyrings/ubuntu-cloudimage-keyring.gpg --status-fd=1 \
  SHA256SUMS.gpg SHA256SUMS >gpg.status
awk -v f="$signer" '$2=="VALIDSIG" && ($3==f || $NF==f) {n++} END {exit (n!=1)}' gpg.status
test "$(awk -v f="*$image" '$2==f {print $1}' SHA256SUMS)" = "$image_sha"
fetch 704048128 "$image"
test "$(stat -c %s "$image")" = 704048128
printf '%s  %s\n' "$image_sha" "$image" | sha256sum --strict -c -
qemu-img info --output=json "$image" | /usr/bin/python3 -I -c \
  'import json,sys; x=json.load(sys.stdin); assert x["format"]=="qcow2" and not x.get("backing-filename") and not x.get("format-specific",{}).get("data",{}).get("data-file")'
chmod 0400 "$image"

# One job-owned regular file, not a host block device.
truncate -s 134217728 inert.raw
test -f inert.raw
test ! -L inert.raw
/usr/sbin/mkfs.ext4 -F -q -U 4a32255b-8b4f-4c8e-9d8f-3eaf0d033e2e \
  -E lazy_itable_init=0,lazy_journal_init=0 inert.raw
test -r /usr/share/OVMF/OVMF_CODE_4M.fd
test -r /usr/share/OVMF/OVMF_VARS_4M.fd
printf 'version: 2\nethernets: {}\n' >network-config

run_guest() {
  local phase=$1 data="$work/inert.raw" readonly=off
  case "$phase" in stage) ;; replay) readonly=on ;; *) return 2 ;; esac
  /usr/bin/python3 -I - "$phase" "$fixture" <<'PY'
import base64, json, pathlib, sys
phase, fixture = sys.argv[1:]
assert phase in {"stage", "replay"}
path = "/var/lib/chvm-inert-guest.sh"
cloud = {
    "users": [], "disable_root": True, "ssh_pwauth": False,
    "package_update": False, "package_upgrade": False, "apt": {"preserve_sources_list": True},
    "write_files": [{"path": path, "permissions": "0700", "encoding": "b64",
                      "content": base64.b64encode(pathlib.Path(fixture).read_bytes()).decode()}],
    "runcmd": [[path, phase]],
    "power_state": {"mode": "poweroff", "condition": True, "timeout": 150},
}
pathlib.Path(phase + "-user").write_text("#cloud-config\n" + json.dumps(cloud) + "\n")
pathlib.Path(phase + "-meta").write_text("instance-id: chvm-jammy-inert-" + phase + "\n")
PY
  cloud-localds --network-config=network-config "$phase.seed" "$phase-user" "$phase-meta"
  qemu-img create -q -f qcow2 -F qcow2 -b "$work/$image" "$phase.qcow2"
  cp -- /usr/share/OVMF/OVMF_VARS_4M.fd "$phase.vars.fd"
  if ! timeout --kill-after=10s 5m qemu-system-x86_64 \
    -machine q35,accel=tcg -cpu max -smp 3 -m 2048 -display none -vga none -serial stdio -monitor none \
    -no-reboot -nic none \
    -drive if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd \
    -drive "if=pflash,format=raw,file=$work/$phase.vars.fd" \
    -drive "file=$work/$phase.qcow2,if=virtio,format=qcow2" \
    -drive "file=$work/$phase.seed,if=virtio,format=raw,readonly=on" \
    -drive "file=$data,if=none,id=inert,format=raw,readonly=$readonly" \
    -device virtio-blk-pci,drive=inert,serial=chvm-inert-stage >"$phase.serial" 2>&1; then
    printf 'Disconnected inert %s guest did not exit normally\n' "$phase" >&2
    return 1
  fi
  if ! verify_guest "$phase"; then
    local stop
    for stop in stock-tools device mount fixture; do
      if tr -d '\r' <"$phase.serial" | grep -Fx "CHVM_INERT_NOEXEC_STOP role=$phase step=$stop" >/dev/null; then
        printf 'Inert %s stopped during %s\n' "$phase" "$stop" >&2
      fi
    done
    return 1
  fi
}
verify_guest() {
  local phase=$1
  local lines
  lines="$(tr -d '\r' <"$phase.serial" | grep '^CHVM_INERT_NOEXEC_PASS ' || true)"
  test "$lines" = "CHVM_INERT_NOEXEC_PASS role=$phase kernel=5.15.0-208-generic"
}
run_guest stage
chmod 0400 inert.raw
printf '%s  %s\n' "$image_sha" "$image" >seal.sha256
sha256sum inert.raw >>seal.sha256
sha256sum --strict -c seal.sha256
run_guest replay
sha256sum --strict -c seal.sha256
printf '%s\n' 'Stock signed Jammy inert ext4/noexec and readonly replay passed; browser/program qualification not attempted.'
