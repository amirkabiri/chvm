#!/usr/bin/env bash
# Called by the reviewed maintained-only runner inside its private job directory.
set -euo pipefail
umask 077
test "$#" = 3
repo="$1"
scripts="$2"
kernel="$3"
work="$PWD"
test "$(id -u)" -ne 0
test -f control-proof.json
test ! -L control-proof.json
sha256sum --strict -c prepared.sha256
/usr/bin/python3 -I - "$kernel" <<'PY'
import json, pathlib, re, sys
kernel, = sys.argv[1:]
assert re.fullmatch(r"5\.15\.0-[0-9]+-generic", kernel)
proof = json.loads(pathlib.Path("control-proof.json").read_text())
rows = pathlib.Path("prepared.sha256").read_text().splitlines()
assert len(rows) == 2
seal = dict(row.split()[::-1] for row in rows)
assert set(seal) == {"guest.qcow2", "vars.fd"}
assert all(re.fullmatch(r"[0-9a-f]{64}", h) for h in seal.values())
assert re.fullmatch(r"[0-9a-f]{64}", proof["qualifiedWitnessSha256"])
assert proof["rendererSandboxVerified"] is True and proof["controlGuestRetired"] is True
assert proof["productReleaseQualification"] is False
assert proof == {
    "schema": "chvm-maintained-ga-control/1", "verifiedImageKernel": kernel,
    "exactVersion": "159.0.8154.112", "qualifiedLanes": ["http", "data"],
    "rendererSandboxVerified": True, "displayBackend": "Xorg-modesetting-virtio-gpu",
    "controlGuestRetired": True, "preparedDiskSha256": seal["guest.qcow2"],
    "preparedVarsSha256": seal["vars.fd"], "qualifiedWitnessSha256": proof["qualifiedWitnessSha256"],
    "productReleaseQualification": False,
}
PY
# No old browser bytes, packed tar or cold VM setup before verified proof above.
mkdir pack candidate key-home
timeout 120s pnpm --dir "$repo" build
test "$(node --version)" = v22.24.0
test "$(npm --version)" = 10.9.9
(cd "$repo"; timeout 60s npm pack --offline --ignore-scripts --pack-destination "$work/pack")
shopt -s nullglob
packs=(pack/chvm-*.tgz)
test "${#packs[@]}" = 1
test -f "${packs[0]}"
test ! -L "${packs[0]}"
install -m 0400 "${packs[0]}" candidate/chvm.tgz
read -r digest _ < <(sha256sum candidate/chvm.tgz)
timeout 15s /usr/bin/python3 -I "$scripts/jammy-packed-m93-cold-guest.py" --check-pack candidate/chvm.tgz "$digest"

# Independent official signing/key pin plus binary SHA; the signed Node payload
# is input to the guest, never a filesystem/credential share.
node_base=https://nodejs.org/dist/v22.24.0
node_sha=d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2
node_signer=5BE8A3F6C8A5C01D106C0AD820B1A390B168D356
fetch() {
  curl --proto '=https' --tlsv1.2 --fail --silent --show-error --max-time 90 \
    --max-filesize "$1" -o "$2" "$3"
}
fetch 50000 node.SHA256 "$node_base/SHASUMS256.txt"
fetch 512 node.sig "$node_base/SHASUMS256.txt.sig"
fetch 40000 node.asc "https://raw.githubusercontent.com/nodejs/release-keys/main/keys/$node_signer.asc"
gpg --no-options --batch --homedir "$work/key-home" --dearmor <node.asc >node.keyring
gpgv --keyring "$work/node.keyring" --status-fd=1 node.sig node.SHA256 >node.status
awk -v f="$node_signer" '$2=="VALIDSIG" && $3==f {n++} END {exit (n!=1)}' node.status
asset=node-v22.24.0-linux-x64.tar.xz
test "$(awk -v f="$asset" '$2==f {print $1}' node.SHA256)" = "$node_sha"
fetch 31188248 candidate/node.tar.xz "$node_base/$asset"
test "$(stat -c %s candidate/node.tar.xz)" = 31188248
printf '%s  %s\n' "$node_sha" candidate/node.tar.xz | sha256sum --strict -c -
genisoimage -quiet -r -J -V CHVMCOLD -o packed-immutable.iso candidate
chmod 0400 packed-immutable.iso
sha256sum packed-immutable.iso >packed-media.sha256

truncate -s 2147483648 packed-data.raw
test -f packed-data.raw
test ! -L packed-data.raw
/usr/sbin/mkfs.ext4 -F -q -U 1018d4ab-074a-43ac-a508-9f63ca9f0b43 \
  -E lazy_itable_init=0,lazy_journal_init=0 packed-data.raw
qemu-img create -q -f qcow2 -F qcow2 -b "$work/guest.qcow2" cold.qcow2
cp -- vars.fd cold.vars.fd
chmod 0600 cold.vars.fd
/usr/bin/python3 -I - "$scripts" "$digest" "$kernel" <<'PY'
import base64, json, pathlib, sys
scripts, digest, kernel = sys.argv[1:]
bound = "/var/lib/chvm-packed-m93-cold-guest"
sources = []
for ext in ("sh", "py"):
    source = pathlib.Path(scripts, "jammy-packed-m93-cold-guest." + ext).read_bytes()
    sources.append({"path": bound + "." + ext, "permissions": "0700", "encoding": "b64",
                    "content": base64.b64encode(source).decode()})
cloud = {"users": [], "disable_root": True, "ssh_pwauth": False,
         "package_update": False, "package_upgrade": False, "apt": {"preserve_sources_list": True},
         "write_files": sources, "runcmd": [[bound + ".sh", digest, kernel, "cold"]],
         "power_state": {"mode": "poweroff", "condition": True, "timeout": 660}}
pathlib.Path("cold-user").write_text("#cloud-config\n" + json.dumps(cloud) + "\n")
pathlib.Path("cold-meta").write_text("instance-id: chvm-packed-m93-cold-v1\n")
PY
cloud-localds cold.seed cold-user cold-meta
# Connectivity is ordinary default VM routing, NOT an endpoint allowlist.
# No guest-mounted host shares, no service credentials and no browser launch.
if ! timeout --kill-after=10s 11m qemu-system-x86_64 \
  -machine q35,accel=tcg -cpu max -smp 3 -m 3072 -display none -vga none -serial stdio -monitor none -no-reboot \
  -drive "if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd" \
  -drive "if=pflash,format=raw,file=$work/cold.vars.fd" \
  -drive "file=$work/cold.qcow2,if=virtio,format=qcow2" \
  -drive "file=$work/cold.seed,if=virtio,format=raw,readonly=on" \
  -drive "file=$work/packed-immutable.iso,if=none,media=cdrom,format=raw,readonly=on,id=packedmedia" \
  -device ide-cd,drive=packedmedia \
  -drive "file=$work/packed-data.raw,if=none,format=raw,id=stagevolume" \
  -device virtio-blk-pci,drive=stagevolume,serial=chvm-packed-stage \
  -netdev user,id=cold -device virtio-net-pci,netdev=cold,romfile= >cold.serial 2>&1; then
  printf '%s\n' 'Cold install-only guest did not exit normally' >&2
  exit 1
fi
actual="$(tr -d '\r' <cold.serial | grep '^CHVM_PACKED_COLD_STAGE_PASS ' || true)"
test "$actual" = "CHVM_PACKED_COLD_STAGE_PASS revision=888991 tar_sha256=$digest"
sha256sum --strict -c prepared.sha256 packed-media.sha256
chmod 0400 packed-data.raw
sha256sum packed-data.raw >packed-data.sha256
sha256sum --strict -c packed-data.sha256
# The connected system overlay, firmware and seed are never reused.
rm -- cold.qcow2 cold.vars.fd cold.seed cold-user cold-meta
printf 'Verified exact packed M93 install and lookup only; no browser launch (%s).\n' "$digest"

# The sealed filesystem survives only as immutable backing. Start a fresh OS
# sibling from prepared Canonical state, not the connected cold overlay.
test ! -e cold.qcow2
test ! -e cold.vars.fd
sha256sum --strict -c prepared.sha256 packed-media.sha256 packed-data.sha256
qemu-img create -q -f qcow2 -F qcow2 -b "$work/guest.qcow2" replay.qcow2
qemu-img create -q -f qcow2 -F raw -b "$work/packed-data.raw" replay-data.qcow2
cp -- vars.fd replay.vars.fd
chmod 0600 replay.vars.fd
/usr/bin/python3 -I - "$scripts" "$digest" <<'PY'
import base64, json, pathlib, sys
folder, digest = sys.argv[1:]
source = pathlib.Path(folder)
paths = {
    "browser-guest": pathlib.Path("browser-guest"),
    "chvm-packed-m93-cold-guest.sh": source / "jammy-packed-m93-cold-guest.sh",
    "chvm-packed-m93-cold-guest.py": source / "jammy-packed-m93-cold-guest.py",
    "chvm-packed-m93-replay-observer.py": source / "jammy-packed-m93-replay-observer.py",
    "chvm-replay-runtime.py": source / "jammy-ga-maintained-only-control.py",
}
files = [{"path": "/var/lib/" + name,
          "permissions": "0700" if name == "browser-guest" or name.endswith(".sh") else "0444",
          "encoding": "b64", "content": base64.b64encode(path.read_bytes()).decode()}
         for name, path in paths.items()]
cloud = {"users": [], "disable_root": True, "ssh_pwauth": False,
         "package_update": False, "package_upgrade": False, "apt": {"preserve_sources_list": True},
         "write_files": files, "runcmd": [["/var/lib/browser-guest", "packed", digest]],
         "power_state": {"mode": "poweroff", "condition": True, "timeout": 600}}
pathlib.Path("replay-user").write_text("#cloud-config\n" + json.dumps(cloud) + "\n")
pathlib.Path("replay-meta").write_text("instance-id: chvm-packed-m93-replay-v1\n")
PY
cloud-localds replay.seed replay-user replay-meta
if ! timeout --kill-after=10s 10m qemu-system-x86_64 \
  -machine q35,accel=tcg -cpu max -smp 3 -m 3072 -display none -vga none -serial stdio -monitor none -no-reboot \
  -drive "if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd" \
  -drive "if=pflash,format=raw,file=$work/replay.vars.fd" \
  -drive "file=$work/replay.qcow2,if=virtio,format=qcow2" \
  -drive "file=$work/replay.seed,if=virtio,format=raw,readonly=on" \
  -drive "file=$work/packed-immutable.iso,if=none,media=cdrom,format=raw,readonly=on,id=packedmedia" \
  -device ide-cd,drive=packedmedia \
  -drive "file=$work/replay-data.qcow2,if=none,format=qcow2,id=stagevolume" \
  -device virtio-blk-pci,drive=stagevolume,serial=chvm-packed-stage \
  -device virtio-vga -nic none >replay.serial 2>&1; then
  printf '%s\n' 'Disconnected packed GUI replay did not power off normally' >&2
  exit 1
fi
sha256sum --strict -c prepared.sha256 packed-media.sha256 packed-data.sha256
/usr/bin/python3 -I - "$kernel" "$digest" <<'PY'
import json, pathlib, sys
kernel, digest = sys.argv[1:]
lines = pathlib.Path("replay.serial").read_text(errors="replace").splitlines()
backend = "Xorg-modesetting-virtio-gpu"
active = f"CHVM_GA_XORG_ACTIVE role=packed backend={backend}"
retired = f"CHVM_GA_XORG_RETIRED role=packed backend={backend}"
passed = f"CHVM_GA_PACKED_PASS kernel={kernel}"
def bounded_count(prefix, exact=True):
    return min(2, sum(row == prefix if exact else row.startswith(prefix) for row in lines))


def diagnose(check):
    phases = ("guest-entry", "stock-no-nic-admitted", "cow-and-media-mounted",
              "offline-tool-entry", "offline-tool-and-receipt")
    xorg_stops = ("drm-device", "xorg-start", "xorg-drm-witness", "active-connector", "xorg-final-witness")
    counts = {name: bounded_count("CHVM_PACKED_REPLAY_PHASE " + name) for name in phases}
    counts.update(xorgActive=bounded_count(active), xorgRetired=bounded_count(retired),
                  guestPass=bounded_count(passed), installedCommand=bounded_count('{"packedExactLocator":', False),
                  renderAndRetirement=bounded_count('{"packedGuiObservations":', False))
    print(json.dumps({"packedReplayFailedGate": check, "markerCountsCappedAt2": counts,
                      "xorgStopPhases": [v for v in xorg_stops if bounded_count("CHVM_GA_XORG_STOP phase=" + v)]}),
          file=sys.stderr, flush=True)


check = "guest-markers"
try:
    assert all(lines.count(marker) == 1 for marker in (active, retired, passed))
    assert not any(row.startswith("CHVM_GA_XORG_STOP ") for row in lines)
    check = "witness-shape-and-order"
    def only(prefix):
        [(index, raw)] = [(i, row) for i, row in enumerate(lines) if row.startswith(prefix)]
        assert len(raw) < 4096
        return index, json.loads(raw)
    i, pre = only('{"packedExactLocator":')
    j, post = only('{"packedGuiObservations":')
    assert lines.index(active) < i < j < lines.index(retired) < lines.index(passed)
    check = "installed-command-witness"
    keys = {"packedExactLocator", "offlineInstallReuse", "unchangedReceipt", "existingEmptyDestinationRefused"}
    assert set(pre) == keys and all(pre[key] is True for key in keys)
    check = "render-and-retirement-witness"
    obs = ("ownedVisibleWindow", "pageGet", "getExactVersion", "getOwnedSocket", "pagePost", "postExactVersion",
           "postOwnedSocket", "postLayout137", "sawBrowserDescendant", "sawRendererDescendant",
           "sawExpectedSandboxOnRenderer", "sawExactRendererImage", "sawLocalPageTitle")
    assert set(post["packedGuiObservations"]) == set(obs)
    assert all(post["packedGuiObservations"][key] is True for key in obs)
    assert post["browserVersion"] == "93.0.4532.0" and post["trustedNonceLayout"] == 137
    assert post["cleanRetirement"] is True and post["unchangedReceiptAfterOpen"] is True
except (AssertionError, KeyError, TypeError, ValueError):
    diagnose(check)
    raise SystemExit("Disconnected packed replay did not qualify.") from None
print(json.dumps({"mode": "packed-m93-offline-gui-replay", "revision": "888991",
                  "kernel": kernel, "tarSha256": digest, "renderedTrustedFixture": True,
                  "disconnected": True, "cleanRetirement": True, "releasePublished": False}))
PY
rm -- replay.qcow2 replay-data.qcow2 replay.vars.fd replay.seed replay-user replay-meta
