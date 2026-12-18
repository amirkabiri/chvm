#!/usr/bin/env bash
# One-off read-only infrastructure test. No historical browser artifact or package.
set -euo pipefail
umask 077
test "$(id -u)" -ne 0
test "$(uname -m)" = x86_64
script_dir="$(dirname "$(realpath -- "$0")")"
fixture="$script_dir/jammy-ga-maintained-control.py"
work="$(mktemp -d "$RUNNER_TEMP/chvm-jammy-ga.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
cd "$work"

image=ubuntu-22.04-server-cloudimg-amd64.img
base=https://cloud-images.ubuntu.com/releases/jammy/release-20261213
image_sha=3b788f8261b332ecda073aae2d3eed458b54a824479c045a4902bc4861932143
signer=D2EB44626FDDC30B513D5BB71A5D6C4C7DB87C81
cft_sha=6b10f4a9d82f26bff4c2ad4884f3ff955245de7cd8c9ec0745eee485fdd2f4eb
fetch() {
  local bytes=$1 target=$2 url=$3
  curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
    --max-time 220 --max-filesize "$bytes" --output "$target" "$url"
}
fetch 100000 SHA256SUMS "$base/SHA256SUMS"
fetch 20000 SHA256SUMS.gpg "$base/SHA256SUMS.gpg"
test -r /usr/share/keyrings/ubuntu-cloudimage-keyring.gpg
gpgv --keyring /usr/share/keyrings/ubuntu-cloudimage-keyring.gpg --status-fd=1 \
  SHA256SUMS.gpg SHA256SUMS >gpg.status
awk -v f="$signer" '$2=="VALIDSIG" && ($3==f || $NF==f) {n++} END {exit (n!=1)}' gpg.status
test "$(awk -v f="*$image" '$2==f {print $1}' SHA256SUMS)" = "$image_sha"
fetch 704048128 "$image" "$base/$image"
test "$(stat -c %s "$image")" = 704048128
printf '%s  %s\n' "$image_sha" "$image" | sha256sum --strict -c -
qemu-img info --output=json "$image" | /usr/bin/python3 -I -c \
  'import json,sys; x=json.load(sys.stdin); assert x["format"]=="qcow2" and not x.get("backing-filename") and not x.get("format-specific",{}).get("data",{}).get("data-file")'
chmod 0400 "$image"
qemu-img create -q -f qcow2 -F qcow2 -b "$work/$image" guest.qcow2
qemu-img resize -q -f qcow2 guest.qcow2 12G
/usr/bin/python3 -I "$fixture" --self-test

cat >prepare-guest <<'GUEST'
#!/bin/bash
set -euo pipefail
. /etc/os-release
test "$ID $VERSION_ID" = 'ubuntu 22.04'
test "$(uname -m)" = x86_64
test "$(uname -r)" = '5.15.0-208-generic'
test "$(cat /sys/module/apparmor/parameters/enabled)" = Y
test -r /usr/share/keyrings/ubuntu-archive-keyring.gpg
install -d -m 0755 /var/lib/chvm-ga
cat >/var/lib/chvm-ga/ubuntu.list <<'APT'
deb [arch=amd64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://archive.ubuntu.com/ubuntu jammy main universe
deb [arch=amd64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://archive.ubuntu.com/ubuntu jammy-updates main universe
deb [arch=amd64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://security.ubuntu.com/ubuntu jammy-security main universe
APT
apt=(/usr/bin/apt-get -o Dir::Etc::sourcelist=/var/lib/chvm-ga/ubuntu.list -o Dir::Etc::sourceparts=- \
     -o Acquire::Retries=2 -o Acquire::https::Timeout=25)
export DEBIAN_FRONTEND=noninteractive
"${apt[@]}" update -q --error-on=any
"${apt[@]}" upgrade -q -y --with-new-pkgs --no-remove
"${apt[@]}" install -q -y --no-install-recommends --no-remove \
  xvfb xauth openbox xdotool libx11-6 libx11-xcb1 libxcomposite1 libxdamage1 \
  libxfixes3 libxrandr2 libxrender1 libxext6 libxshmfence1 libxkbcommon0 libxcb1 \
  libasound2 libatk1.0-0 libatk-bridge2.0-0 libatspi2.0-0 libcairo2 libcups2 \
  libdbus-1-3 libdrm2 libexpat1 libgbm1 libglib2.0-0 libgtk-3-0 libnspr4 libnss3 \
  libpango-1.0-0 libpangocairo-1.0-0 fonts-liberation
rm -- /var/lib/chvm-ga/ubuntu.list
/usr/sbin/useradd -m -s /usr/sbin/nologin chvmcontrol
test "$(id -u chvmcontrol)" -ne 0
test "$(uname -r)" = '5.15.0-208-generic'
latest="$(dpkg-query -W -f='${db:Status-Status} ${Package}\n' 'linux-image-5.15.0-*-generic' \
  | sed -n -E 's/^installed linux-image-(5\.15\.0-[0-9]+-generic)$/\1/p' | sort -V | tail -1)"
[[ "$latest" =~ ^5\.15\.0-[0-9]+-generic$ ]]
printf '%s\n' "$latest" >/var/lib/chvm-ga/prepared
printf '\nCHVM_GA_PREPARED kernel=%s\n' "$latest" >/dev/ttyS0
GUEST

cat >control-guest <<'GUEST'
#!/bin/bash
set -euo pipefail
. /etc/os-release
test "$ID $VERSION_ID" = 'ubuntu 22.04'
test "$(uname -m)" = x86_64
[[ "$(uname -r)" =~ ^5\.15\.0-[0-9]+-generic$ ]]
test "$(cat /var/lib/chvm-ga/prepared)" = "$(uname -r)"
test "$(cat /sys/module/apparmor/parameters/enabled)" = Y
test "$(ls -1 /sys/class/net)" = lo
test -z "$(/usr/sbin/ip -4 route show default)"
test -z "$(/usr/sbin/ip -6 route show default)"
mkdir -m 0700 /mnt/chvm-offline
mount -t iso9660 -o ro,nosuid,nodev,noexec /dev/sr0 /mnt/chvm-offline
home="$(getent passwd chvmcontrol | cut -d: -f6)"
test "$home" = /home/chvmcontrol
lab="$home/control-lab"
install -d -m 0700 -o chvmcontrol -g chvmcontrol "$lab" "$lab/control"
install -m 0400 -o chvmcontrol -g chvmcontrol /mnt/chvm-offline/browser.zip "$lab/control/browser.zip"
install -m 0400 -o chvmcontrol -g chvmcontrol /mnt/chvm-offline/observe.py "$lab/observe.py"
umount /mnt/chvm-offline
before="$(readlink /proc/self/ns/net)"
runuser -u chvmcontrol -- /usr/bin/env -i PATH=/usr/bin:/bin LANG=C.UTF-8 HOME="$home" \
  /usr/bin/python3 -I "$lab/observe.py" --stage "$lab"
# No emulated NIC, plus a separately checked private loopback namespace.
# Neither the guest kernel policy nor browser sandbox settings are changed.
unshare --net -- /bin/bash -ceu '
  /usr/sbin/ip link set lo up
  exec /usr/sbin/runuser -u chvmcontrol -- /usr/bin/env -i HOME="$1" PATH=/usr/bin:/bin LANG=C.UTF-8 \
    /usr/bin/xvfb-run -a --server-args="-screen 0 1024x768x24 -nolisten tcp" /bin/bash -ceu '"'"'
      /usr/bin/openbox --sm-disable >/dev/null 2>&1 &
      wm=$!
      trap "kill $wm 2>/dev/null || :" EXIT
      /usr/bin/env -i HOME="$1" PATH=/usr/bin:/bin LANG=C.UTF-8 DISPLAY="$DISPLAY" XAUTHORITY="$XAUTHORITY" \
        /usr/bin/python3 -I "$1/observe.py" --isolated "$1" "$2"
    '"'"' sh "$2" "$3"
' sh "$home" "$lab" "$before" >/dev/ttyS0
touch /var/lib/chvm-ga/control-ok
printf '\nCHVM_GA_CONTROL_PASS kernel=%s\n' "$(uname -r)" >/dev/ttyS0
GUEST

make_seed() {
  local phase=$1 script=$2 marker=$3
  python3 -I - "$phase" "$script" "$marker" <<'PY'
import base64, json, pathlib, sys
phase, script, marker = sys.argv[1:]
path = "/var/lib/chvm-ga/" + script
cloud = {
    "users": [], "disable_root": True, "ssh_pwauth": False,
    "package_update": False, "package_upgrade": False,
    "apt": {"preserve_sources_list": True},
    "write_files": [{"path": path, "permissions": "0700", "encoding": "b64",
                      "content": base64.b64encode(pathlib.Path(script).read_bytes()).decode()}],
    "runcmd": [[path]],
    "power_state": {"mode": "poweroff", "condition": ["/usr/bin/test", "-f", marker],
                    "timeout": 720},
}
pathlib.Path(phase + "-user").write_text("#cloud-config\n" + json.dumps(cloud) + "\n")
pathlib.Path(phase + "-meta").write_text("instance-id: chvm-jammy-ga-" + phase + "\n")
PY
  cloud-localds "$phase.seed" "$phase-user" "$phase-meta"
}
make_seed prepare prepare-guest /var/lib/chvm-ga/prepared
make_seed control control-guest /var/lib/chvm-ga/control-ok

test -r /usr/share/OVMF/OVMF_CODE_4M.fd
cp -- /usr/share/OVMF/OVMF_VARS_4M.fd vars.fd
args=(-machine q35,accel=tcg -cpu max -smp 3 -m 3072 -display none -vga none -serial stdio \
      -monitor none -no-reboot -drive "if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd" \
      -drive "if=pflash,format=raw,file=$work/vars.fd" -drive "file=$work/guest.qcow2,if=virtio,format=qcow2")
if ! timeout --kill-after=10s 12m qemu-system-x86_64 "${args[@]}" \
  -drive "file=$work/prepare.seed,if=virtio,format=raw,readonly=on" \
  -netdev user,id=prep -device virtio-net-pci,netdev=prep,romfile= >prepare.serial 2>&1; then
  printf '%s\n' 'Canonical guest package preparation did not exit normally' >&2
  grep -E 'CHVM_GA_|(^E: )|(^qemu-system-x86_64: )' prepare.serial | tail -12 >&2 || true
  exit 1
fi
prepared_kernel="$(tr -d '\r' <prepare.serial | sed -n -E 's/^CHVM_GA_PREPARED kernel=(5\.15\.0-[0-9]+-generic)$/\1/p')"
[[ "$prepared_kernel" =~ ^5\.15\.0-[0-9]+-generic$ ]]

mkdir iso
fetch 209036698 iso/browser.zip \
  'https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.112/linux64/chrome-linux64.zip?generation=1797461210035963'
test "$(stat -c %s iso/browser.zip)" = 209036698
printf '%s  %s\n' "$cft_sha" iso/browser.zip | sha256sum --strict -c -
cp -- "$fixture" iso/observe.py
genisoimage -quiet -R -J -V CHVMCONTROL -o control.iso iso
if ! timeout --kill-after=10s 10m qemu-system-x86_64 "${args[@]}" \
  -drive "file=$work/control.seed,if=virtio,format=raw,readonly=on" \
  -drive "file=$work/control.iso,if=none,media=cdrom,format=raw,readonly=on,id=controlmedia" -device ide-cd,drive=controlmedia \
  -nic none >control.serial 2>&1; then
  printf '%s\n' 'Disconnected maintained-browser control did not exit normally' >&2
  grep -E '^CHVM_GA_|^\{"version":|^qemu-system-x86_64: ' control.serial | tail -12 >&2 || true
  exit 1
fi
grep -E '^CHVM_GA_|^\{"version":' control.serial
tr -d '\r' <control.serial | grep -Fx "CHVM_GA_CONTROL_PASS kernel=$prepared_kernel" >/dev/null
test "$(grep -Ec '"qualifiedWitnessesCoObserved": true' control.serial)" = 2
