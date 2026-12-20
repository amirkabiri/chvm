#!/usr/bin/env bash
# Maintained-only Xorg/virtio DRM control. No product/package action.
set -euo pipefail
umask 077
test "$(id -u)" -ne 0
test "$(uname -m)" = x86_64
script_dir="$(dirname "$(realpath -- "$0")")"
repo="$(realpath -- "$script_dir/../../..")"
fixture="$script_dir/jammy-ga-maintained-only-control.py"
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
  xserver-xorg-core xserver-xorg-input-libinput libgl1-mesa-dri x11-xserver-utils kbd \
  xauth openbox xdotool libx11-6 libx11-xcb1 libxcomposite1 libxdamage1 \
  libxfixes3 libxrandr2 libxrender1 libxext6 libxshmfence1 libxkbcommon0 libxcb1 \
  libasound2 libatk1.0-0 libatk-bridge2.0-0 libatspi2.0-0 libcairo2 libcups2 \
  libdbus-1-3 libdrm2 libexpat1 libgbm1 libglib2.0-0 libgtk-3-0 libnspr4 libnss3 \
  libpango-1.0-0 libpangocairo-1.0-0 fonts-liberation
/usr/sbin/useradd -m -s /usr/sbin/nologin chvmcontrol
/usr/sbin/groupadd --gid 1750 chvmstage
/usr/sbin/useradd --uid 1750 --gid 1750 --no-create-home --shell /usr/sbin/nologin chvmstage
test "$(id -u chvmcontrol)" -ne 0
test "$(uname -r)" = '5.15.0-208-generic'
latest="$(dpkg-query -W -f='${db:Status-Status} ${Package}\n' 'linux-image-5.15.0-*-generic' \
  | sed -n -E 's/^installed linux-image-(5\.15\.0-[0-9]+-generic)$/\1/p' | sort -V | tail -1)"
[[ "$latest" =~ ^5\.15\.0-[0-9]+-generic$ ]]
# Use only the signed official matching module if the cloud kernel package omitted it.
if ! /usr/sbin/modinfo -k "$latest" virtio_gpu >/dev/null 2>&1; then
  "${apt[@]}" install -q -y --no-install-recommends --no-remove "linux-modules-extra-$latest"
fi
/usr/sbin/modinfo -k "$latest" virtio_gpu >/dev/null
test -x /usr/lib/xorg/Xorg
test ! -x /usr/bin/Xvfb
rm -- /var/lib/chvm-ga/ubuntu.list
printf '%s\n' "$latest" >/var/lib/chvm-ga/prepared
printf '\nCHVM_GA_PREPARED kernel=%s\n' "$latest" >/dev/ttyS0
GUEST

cat >browser-guest <<'GUEST'
#!/bin/bash
set -euo pipefail
role=$1
case "$role" in
  control) user=chvmcontrol; marker=CHVM_GA_CONTROL_PASS ;;
  packed)
    user=chvmstage; marker=CHVM_GA_PACKED_PASS
    printf '\nCHVM_PACKED_REPLAY_PHASE guest-entry\n' >/dev/ttyS0
    ;;
  *) exit 2 ;;
esac
. /etc/os-release
test "$ID $VERSION_ID" = 'ubuntu 22.04'
test "$(uname -m)" = x86_64
[[ "$(uname -r)" =~ ^5\.15\.0-[0-9]+-generic$ ]]
test "$(cat /var/lib/chvm-ga/prepared)" = "$(uname -r)"
test "$(cat /sys/module/apparmor/parameters/enabled)" = Y
test "$(ls -1 /sys/class/net)" = lo
test -z "$(/usr/sbin/ip -4 route show default)"
test -z "$(/usr/sbin/ip -6 route show default)"
if [[ "$role" = control ]]; then
  mkdir -m 0700 /mnt/chvm-offline
  mount -t iso9660 -o ro,nosuid,nodev,noexec /dev/sr0 /mnt/chvm-offline
  home="$(getent passwd "$user" | cut -d: -f6)"
  test "$home" = "/home/$user"
  lab="$home/browser-lab"
  test ! -e "$lab"
  test ! -e /var/lib/chvm-ga/control-ok
  install -d -m 0700 -o "$user" -g "$user" "$lab" "$lab/$role"
  install -m 0400 -o "$user" -g "$user" /mnt/chvm-offline/browser.zip "$lab/$role/browser.zip"
  install -m 0400 -o "$user" -g "$user" /mnt/chvm-offline/observe.py "$lab/observe.py"
  umount /mnt/chvm-offline
  before="$(readlink /proc/self/ns/net)"
  runuser -u "$user" -- /usr/bin/env -i PATH=/usr/bin:/bin LANG=C.UTF-8 HOME="$home" \
    /usr/bin/python3 -I "$lab/observe.py" --stage "$role" "$lab"
else
  [[ "$2" =~ ^[a-f0-9]{64}$ ]]  # Packed tar digest from trusted same-run host.
  printf '\nCHVM_PACKED_REPLAY_PHASE stock-no-nic-admitted\n' >/dev/ttyS0
  /var/lib/chvm-packed-m93-cold-guest.sh "$2" "$(/usr/bin/uname -r)" replay
  printf '\nCHVM_PACKED_REPLAY_PHASE offline-tool-and-receipt\n' >/dev/ttyS0
  home=/var/lib/chvm-packed-cold/consumer
  lab="$home/browser-lab"
  install -d -m 0700 -o "$user" -g "$user" "$lab"
  before="$(readlink /proc/self/ns/net)"
fi
# Plain 2-D emulated display hardware, not virgl/passthrough. Xorg is the
# distro's console X server; the window manager and browser run unprivileged.
umask 077
phase=drm-device
trap 'printf "\nCHVM_GA_XORG_STOP phase=%s\n" "$phase" >/dev/ttyS0
      /usr/bin/systemctl stop chvm-ga-xorg.service >/dev/null 2>&1 || true
      if [[ "$role" = packed ]]; then umount -- /mnt/chvm-packed-data >/dev/null 2>&1 || true; fi' EXIT
test -x /usr/lib/xorg/Xorg
test ! -x /usr/bin/Xvfb
/usr/sbin/modprobe virtio_gpu
drm=()
for path in /sys/class/drm/card[0-9]*; do
  card="${path##*/}"
  [[ "$card" =~ ^card[0-9]+$ ]] || continue
  [[ "$(readlink -f "$path/device/driver")" == */virtio_gpu ]] || continue
  test -c "/dev/dri/$card"
  drm+=("/dev/dri/$card")
done
test "${#drm[@]}" -eq 1
drm="${drm[0]}"
phase=xorg-start
install -d -m 0700 /run/chvm-xorg
test ! -e /tmp/.X11-unix/X71 && test ! -e /tmp/.X71-lock
touch /run/chvm-xorg/auth
/usr/bin/xauth -f /run/chvm-xorg/auth add :71 MIT-MAGIC-COOKIE-1 "$(/usr/bin/mcookie)"
install -m 0400 -o "$user" -g "$user" /run/chvm-xorg/auth "$lab/Xauthority"
cat >/run/chvm-xorg/xorg.conf <<XORG
Section "Device"
  Identifier "virtio-kms"
  Driver "modesetting"
  Option "kmsdev" "$drm"
EndSection
Section "Screen"
  Identifier "virtio-screen"
  Device "virtio-kms"
  DefaultDepth 24
EndSection
XORG
/usr/bin/chvt 7
/usr/bin/systemd-run --quiet --unit=chvm-ga-xorg.service --property=Type=exec \
  --property=StandardInput=tty --property=TTYPath=/dev/tty7 \
  --property=StandardOutput=null --property=StandardError=null \
  /usr/lib/xorg/Xorg :71 vt7 -keeptty -nolisten tcp -noreset \
  -auth /run/chvm-xorg/auth -config /run/chvm-xorg/xorg.conf -logfile /run/chvm-xorg/Xorg.log

drm_identity="$(stat -Lc %t:%T "$drm")"
xorg_witness() {
  local pid fd
  pid="$(/usr/bin/systemctl show --property=MainPID --value chvm-ga-xorg.service)" || return 1
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
  test "$(readlink -f "/proc/$pid/exe")" = /usr/lib/xorg/Xorg || return 1
  test -S /tmp/.X11-unix/X71 || return 1
  grep -Eq '\(II\) modeset\(0\):' /run/chvm-xorg/Xorg.log || return 1
  for fd in "/proc/$pid"/fd/*; do
    if test -c "$fd" && test "$(stat -Lc %t:%T "$fd")" = "$drm_identity"; then
      printf '%s\n' "$pid"
      return 0
    fi
  done
  return 1
}
phase=xorg-drm-witness
xorg_pid=
for _ in {1..40}; do
  if xorg_pid="$(xorg_witness)"; then break; fi
  sleep 0.5
done
test -n "$xorg_pid"

phase=active-connector
# The pathname X socket survives the new network namespace. -nolisten tcp
# and the private Xauthority cookie are mandatory; no xhost/ACL changes.
unshare --net -- /bin/bash -ceu '
  /usr/sbin/ip link set lo up
  exec /usr/sbin/runuser -u "$5" -- /usr/bin/env -i HOME="$1" PATH=/usr/bin:/bin LANG=C.UTF-8 \
    DISPLAY=:71 XAUTHORITY="$2/Xauthority" /bin/bash -ceu '"'"'
      mode=
      for _ in {1..20}; do
        if mode="$(/usr/bin/timeout 2s /usr/bin/xrandr --current 2>/dev/null)"; then break; fi
        sleep 0.5
      done
      test -n "$mode"
      printf "%s\\n" "$mode" | /usr/bin/awk '"'"'"'"'"'"'"'"'
        /^Virtual-[0-9]+ connected/ {
          for (i=3; i<=NF; i++) if ($i ~ /^[0-9]+x[0-9]+[+]0[+]0$/) {
            split($i, a, /[x+]/); if (a[1]>=1024 && a[2]>=768) n++
          }
        }
        END {exit (n!=1)}
      '"'"'"'"'"'"'"'"'
      printf "\\nCHVM_GA_XORG_ACTIVE role=%s backend=Xorg-modesetting-virtio-gpu\\n" "$3"
      /usr/bin/openbox --sm-disable >/dev/null 2>&1 &
      wm=$!
      trap "kill $wm 2>/dev/null || :" EXIT
      if [[ "$3" = control ]]; then
        /usr/bin/env -i HOME="$HOME" PATH=/usr/bin:/bin LANG=C.UTF-8 DISPLAY="$DISPLAY" XAUTHORITY="$XAUTHORITY" \
          /usr/bin/python3 -I "$1/observe.py" --isolated "$3" "$1" "$2"
      else
        /usr/bin/env -i HOME="$HOME" CHVM_HOME="/mnt/chvm-packed-data/home with spaces" \
          PATH=/opt/chvm-verified-node-22.24.0/bin:/usr/bin:/bin LANG=C.UTF-8 CI=1 \
          CHVM_DISABLE_UPDATE_CHECK=1 DISPLAY="$DISPLAY" XAUTHORITY="$XAUTHORITY" \
          /usr/bin/python3 -I -B /var/lib/chvm-packed-m93-replay-observer.py \
          "$HOME/node_modules/.bin/chvm" "$2"
      fi
    '"'"' sh "$2" "$3" "$4"
' sh "$home" "$lab" "$before" "$role" "$user" >/dev/ttyS0
phase=xorg-final-witness
test "$(xorg_witness)" = "$xorg_pid"
/usr/bin/systemctl stop chvm-ga-xorg.service
test "$(/usr/bin/systemctl show --property=MainPID --value chvm-ga-xorg.service)" = 0
test ! -S /tmp/.X11-unix/X71
trap - EXIT
printf '\nCHVM_GA_XORG_RETIRED role=%s backend=Xorg-modesetting-virtio-gpu\n' "$role" >/dev/ttyS0
if [[ "$role" = packed ]]; then
  sync -f /mnt/chvm-packed-data
  umount -- /mnt/chvm-packed-data
fi
touch "/var/lib/chvm-ga/$role-ok"
printf '\n%s kernel=%s\n' "$marker" "$(uname -r)" >/dev/ttyS0
GUEST

make_seed() {
  local phase=$1 script=$2 marker=$3 role=${4-}
  python3 -I - "$phase" "$script" "$marker" "$role" <<'PY'
import base64, json, pathlib, sys
phase, script, marker, role = sys.argv[1:]
assert (phase == "prepare" and not role) or (phase == role and role in {"control"})
path = "/var/lib/chvm-ga/" + script
cloud = {
    "users": [], "disable_root": True, "ssh_pwauth": False,
    "package_update": False, "package_upgrade": False,
    "apt": {"preserve_sources_list": True},
    "write_files": [{"path": path, "permissions": "0700", "encoding": "b64",
                      "content": base64.b64encode(pathlib.Path(script).read_bytes()).decode()}],
    "runcmd": [[path, role] if role else [path]],
    "power_state": {"mode": "poweroff", "condition": True if role else ["/usr/bin/test", "-f", marker],
                    "timeout": 720},
}
pathlib.Path(phase + "-user").write_text("#cloud-config\n" + json.dumps(cloud) + "\n")
pathlib.Path(phase + "-meta").write_text("instance-id: chvm-jammy-ga-" + phase + "\n")
PY
  cloud-localds "$phase.seed" "$phase-user" "$phase-meta"
}
make_seed prepare prepare-guest /var/lib/chvm-ga/prepared
make_seed control browser-guest /var/lib/chvm-ga/control-ok control

test -r /usr/share/OVMF/OVMF_CODE_4M.fd
cp -- /usr/share/OVMF/OVMF_VARS_4M.fd vars.fd
args=(-machine q35,accel=tcg -cpu max -smp 3 -m 3072 -display none -vga none -serial stdio \
      -monitor none -no-reboot -drive "if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd" \
     )
prep_disk=(-drive "if=pflash,format=raw,file=$work/vars.fd" -drive "file=$work/guest.qcow2,if=virtio,format=qcow2")
if ! timeout --kill-after=10s 12m qemu-system-x86_64 "${args[@]}" "${prep_disk[@]}" \
  -drive "file=$work/prepare.seed,if=virtio,format=raw,readonly=on" \
  -netdev user,id=prep -device virtio-net-pci,netdev=prep,romfile= >prepare.serial 2>&1; then
  printf '%s\n' 'Canonical guest package preparation did not exit normally' >&2
  grep -E 'CHVM_GA_|(^E: )|(^qemu-system-x86_64: )' prepare.serial | tail -12 >&2 || true
  exit 1
fi
prepared_kernel="$(tr -d '\r' <prepare.serial | sed -n -E 's/^CHVM_GA_PREPARED kernel=(5\.15\.0-[0-9]+-generic)$/\1/p')"
[[ "$prepared_kernel" =~ ^5\.15\.0-[0-9]+-generic$ ]]

# Preserve the exact prepared disk and UEFI state from the completed prep boot.
# The disconnected control sibling cannot change the prepared disk or original UEFI variables.
chmod 0400 guest.qcow2 vars.fd
sha256sum guest.qcow2 vars.fd > prepared.sha256
mkdir iso
fetch 209036698 iso/browser.zip \
  'https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.112/linux64/chrome-linux64.zip?generation=1797461210035963'
test "$(stat -c %s iso/browser.zip)" = 209036698
printf '%s  %s\n' "$cft_sha" iso/browser.zip | sha256sum --strict -c -
cp -- "$fixture" iso/observe.py
genisoimage -quiet -R -J -V CHVMCONTROL -o control.iso iso
chmod 0400 control.iso

verify_serial() {
  /usr/bin/python3 -I - "$1" "$2" "$prepared_kernel" <<'PY'
import hashlib
import json
from pathlib import Path
import sys
filename, role, kernel = sys.argv[1:]
assert role == "control"
version, marker, lanes = "159.0.8154.112", "CHVM_GA_CONTROL_PASS", ("http", "data")
lines = Path(filename).read_text(encoding="utf-8", errors="replace").splitlines()
witnesses, witness_positions = [], []
for index, line in enumerate(lines):
    if not line.startswith('{"version":'):
        continue
    if len(line) > 4096 or len(witnesses) >= len(lanes):
        raise SystemExit("Unexpected offline witness count or size.")
    try:
        witness = json.loads(line)
    except ValueError:
        raise SystemExit("Invalid offline witness encoding.") from None
    if not isinstance(witness, dict) or not isinstance(witness.get("observed"), dict):
        raise SystemExit("Invalid offline witness fields.")
    witnesses.append(witness)
    witness_positions.append(index)
required = ("ownedVisibleWindow", "sawExactStaticTitle", "sawActiveOwnedWindow",
            "sawVisiblePixelPattern", "sawExpectedSandboxOnRenderer", "sawExactRendererImage")
http = ("pageGet", "getExactVersion", "getOwnedSocket", "authorizedPageResponse")
categories = {"no-usable-sandbox", "zygote", "missing-library", "other-fatal", "check-failed"}
phases = {"dispatch", "owned-window", "independent-gui-witnesses"}
paint_categories = {"not-attempted", "display-unavailable", "x-protocol-error",
                    "window-geometry-unavailable", "screen-geometry-unavailable", "screen-translation-unavailable",
                    "depth-not-24", "size-out-of-bounds", "outside-screen", "image-unavailable",
                    "pattern-not-found", "matched"}
paint_ranges = {"width": (1, 65535), "height": (1, 65535), "depth": (1, 64),
                "rootWidth": (1, 65535), "rootHeight": (1, 65535),
                "x": (-65535, 65535), "y": (-65535, 65535)}
def safe_paint(x):
    paint = x.get("paint")
    if not isinstance(paint, dict):
        return {}
    note = {}
    for k, (lo, hi) in paint_ranges.items():
        v = paint.get(k)
        if type(v) is int and lo <= v <= hi:
            note[k] = v
    category = paint.get("category")
    if isinstance(category, str) and category in paint_categories:
        note["category"] = category
    return note

def bounded_match(x):
    paint = safe_paint(x)
    return (paint.keys() == paint_ranges.keys() | {"category"}
            and paint["category"] == "matched" and paint["depth"] == 24
            and paint["width"] <= 1024 and paint["height"] <= 768
            and 0 <= paint["x"] <= paint["rootWidth"] - paint["width"]
            and 0 <= paint["y"] <= paint["rootHeight"] - paint["height"])

backend = "Xorg-modesetting-virtio-gpu"
active = f"CHVM_GA_XORG_ACTIVE role={role} backend={backend}"
retired = f"CHVM_GA_XORG_RETIRED role={role} backend={backend}"
passed = f"{marker} kernel={kernel}"
if not (all(lines.count(value) == 1 for value in (active, retired, passed))
        and lines.index(active) < min(witness_positions, default=-1)
        and max(witness_positions, default=-1) < lines.index(retired) < lines.index(passed)
        and not any(line.startswith("CHVM_GA_XORG_STOP ") for line in lines)
        and tuple(x.get("lane") for x in witnesses) == lanes
        and all(x.get("version") == version and x.get("navigation") == "startup-url"
                and x.get("qualifiedWitnessesCoObserved") is True and x.get("browserLaneFullyExited") is True
                and all(x["observed"].get(key) is True for key in required)
                and bounded_match(x)
                and all(x["observed"].get(key) is (x["lane"] == "http") for key in http)
                for x in witnesses)):
    # Fixed fields only. Do not forward raw browser/guest output, paths, titles, or URLs.
    for x in witnesses[:len(lanes)]:
        lane = x.get("lane")
        if x.get("version") != version or lane not in lanes:
            continue
        status = x.get("browserExitBeforeTeardown")
        diagnostic = x.get("diagnostic")
        phase = x.get("stoppedAt")
        observed = x.get("observed", {})
        print(json.dumps({"exactVersion": version, "lane": lane, "qualified": False,
                          "stoppedAt": phase if isinstance(phase, str) and phase in phases else None,
                          "diagnostic": diagnostic if isinstance(diagnostic, str) and diagnostic in categories else None,
                          "browserExitBeforeTeardown": status if type(status) is int and -64 <= status <= 255 else None,
                          "browserLaneFullyExited": x.get("browserLaneFullyExited") is True,
                          "paint": safe_paint(x),
                          "observed": {key: observed.get(key) is True for key in required + http}}), flush=True)
    for stage in ("drm-device", "xorg-start", "xorg-drm-witness", "active-connector", "xorg-final-witness"):
        if lines.count(f"CHVM_GA_XORG_STOP phase={stage}") == 1:
            print(json.dumps({"exactVersion": version, "xorgStoppedAt": stage,
                              "xorgActiveConnectorVerified": lines.count(f"CHVM_GA_XORG_ACTIVE role={role} backend={backend}") == 1}),
                  flush=True)
    raise SystemExit("Exact offline Xorg witness did not qualify; no release qualification.")
seal_rows = Path("prepared.sha256").read_text().splitlines()
assert len(seal_rows) == 2
seal = dict(entry.split()[::-1] for entry in seal_rows)
assert set(seal) == {"guest.qcow2", "vars.fd"}
assert all(len(value) == 64 and all(c in "0123456789abcdef" for c in value) for value in seal.values())
proof = {
    "schema": "chvm-maintained-ga-control/1",
    "verifiedImageKernel": kernel, "exactVersion": version,
    "qualifiedLanes": list(lanes), "rendererSandboxVerified": True, "displayBackend": backend,
    "controlGuestRetired": True,
    "preparedDiskSha256": seal["guest.qcow2"], "preparedVarsSha256": seal["vars.fd"],
    "qualifiedWitnessSha256": hashlib.sha256(json.dumps(witnesses, sort_keys=True,
                                                        separators=(",", ":")).encode()).hexdigest(),
    "productReleaseQualification": False,
}
print(json.dumps(proof, sort_keys=True, separators=(",", ":")), flush=True)
PY
}

run_guest() {
  local phase=$1
  case "$phase" in control) ;; *) return 2 ;; esac
  sha256sum --strict -c prepared.sha256
  qemu-img create -q -f qcow2 -F qcow2 -b "$work/guest.qcow2" "$phase.qcow2"
  cp -- vars.fd "$phase.vars.fd"
  chmod 0600 "$phase.vars.fd"
  if ! timeout --kill-after=10s 10m qemu-system-x86_64 "${args[@]}" \
    -drive "if=pflash,format=raw,file=$work/$phase.vars.fd" \
    -drive "file=$work/$phase.qcow2,if=virtio,format=qcow2" \
    -drive "file=$work/$phase.seed,if=virtio,format=raw,readonly=on" \
    -drive "file=$work/$phase.iso,if=none,media=cdrom,format=raw,readonly=on,id=testmedia" \
    -device ide-cd,drive=testmedia -device virtio-vga -nic none >"$phase.serial" 2>&1; then
    printf 'Disconnected %s browser guest did not exit normally\n' "$phase" >&2
    return 1
  fi
  sha256sum --strict -c prepared.sha256
}

# Only report success after normal retirement and the exact two-lane witness.
run_guest control
if ! verify_serial control.serial control >control-proof.json; then
  cat control-proof.json >&2
  exit 1
fi
cat control-proof.json
chmod 0400 control-proof.json
bash "$script_dir/jammy-packed-m93-cold-host.sh" "$repo" "$script_dir" "$prepared_kernel"
