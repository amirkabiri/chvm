"""Inspect one Mozilla artifact on a disposable CI host. Never launch it."""

import hashlib
import json
import os
import platform
import plistlib
import re
import stat
import subprocess
import tempfile
from pathlib import Path

URL = ("https://archive.mozilla.org/pub/firefox/releases/153.8.0esr/"
       "mac/en-US/Firefox%20153.8.0esr.dmg")
SIZE = 154_975_525
SHA256 = "697d584970b54874ee42b27a112c995362430c4119eb1c469dd692ece92cd132"
HDI = "/usr/bin/hdiutil"


def need(condition, message):
    if not condition:
        raise ValueError(message)


def run(executable, *args, timeout=25):
    # Arguments are passed literally. Never send a mounted path to a shell.
    result = subprocess.run(
        [executable, *map(str, args)], check=False, timeout=timeout,
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    if result.returncode != 0:
        raise ValueError(f"{Path(executable).name} failed ({result.returncode}).")
    return result.stdout, result.stderr


def image_devices(info, image, mount):
    """Accept devices only for the exact image attached within this job."""
    own = [item for item in info["images"] if item.get("image-path") == str(image)]
    need(len(own) <= 1, "Found more than one association for the private disk image.")
    if not own:
        return None
    entries = own[0]["system-entities"]
    roots = [e["dev-entry"] for e in entries
             if isinstance(e.get("dev-entry"), str)
             and re.fullmatch(r"/dev/disk[0-9]+", e["dev-entry"])]
    mounts = [e["mount-point"] for e in entries if e.get("mount-point")]
    need(len(roots) == 1 and mounts in ([], [str(mount)]),
         "Could not prove the image device and private volume identity.")
    return roots[0], bool(mounts)


def verify_signature(app):
    # Keep verification identical; classify only fixed messages from stderr.
    # Paths and arbitrary subprocess diagnostics do not belong in public CI logs.
    result = subprocess.run(
        ["/usr/bin/codesign", "--verify", "--strict", "--deep",
         "--test-requirement", "anchor apple generic", str(app)],
        check=False, timeout=60, stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    if result.returncode != 0:
        diagnostic = result.stderr[:8192].decode("utf-8", errors="replace").lower()
        markers = {
            "option-or-usage": ("unrecognized option", "illegal option", "usage:"),
            "requirement": ("test-requirement:", "failed to satisfy code requirement"),
            "resource-seal": ("sealed resource", "resource envelope", "unsealed content",
                              "invalid resource", "no resources"),
            "nested-code": ("in subcomponent:",),
            "not-signed": ("not signed at all", "no signature"),
            "signature-invalid": ("code or signature modified", "invalid signature",
                                  "invalid or unsupported format", "bundle format"),
            "trust": ("certificate", "trust", "cssmerr_", "errsec"),
            "filesystem": ("permission denied", "operation not permitted",
                           "no such file", "read-only file system"),
        }
        kinds = [kind for kind, phrases in markers.items()
                 if any(phrase in diagnostic for phrase in phrases)]
        label = ", ".join(kinds) or "unclassified"
        raise ValueError(f"Strict static codesign verification failed ({result.returncode}): {label}.")


def inspect(mount):
    flag = getattr(os, "ST_RDONLY", None)
    need(flag is not None and os.statvfs(mount).f_flag & flag,
         "The private volume is not demonstrably read-only.")
    app = mount / "Firefox.app"
    need(app.is_dir() and app.resolve(strict=True) == app,
         "Expected a direct Firefox.app bundle in the pinned image.")
    plist = app / "Contents/Info.plist"
    need(plist.resolve(strict=True) == plist and plist.is_file() and plist.stat().st_size < 128_000,
         "Expected a bounded direct Firefox Info.plist.")
    info = plistlib.loads(plist.read_bytes())
    need(info.get("CFBundleShortVersionString") == "153.8.0"
         and info.get("CFBundleExecutable") == "firefox"
         and info.get("CFBundleIdentifier") == "org.mozilla.firefox",
         "Unexpected Firefox app identity.")
    slices = {}
    for name in ("firefox", "XUL"):
        binary = app / "Contents/MacOS" / name
        need(binary.is_file() and binary.resolve(strict=True) == binary,
             "Expected a direct binary in the verified bundle.")
        observed = run("/usr/bin/lipo", "-archs", binary)[0].decode("ascii").split()
        need("arm64" in observed and set(observed) <= {"arm64", "x86_64"},
             "Expected a native Apple Silicon slice in the verified bundle.")
        slices[name] = observed

    verify_signature(app)
    details = run("/usr/bin/codesign", "-d", "--verbose=4", app)[1].decode("utf-8")
    team = re.findall(r"(?m)^TeamIdentifier=([A-Z0-9]{10})$", details)
    need(len(team) == 1, "Expected a signed app team identifier.")
    return {
        "versionDeclared": info["CFBundleShortVersionString"],
        "bundleIdentifier": info["CFBundleIdentifier"],
        "runtimeArchitecture": None,
        "machOSlices": slices,
        "declaredMinMacOS": info.get("LSMinimumSystemVersion"),
        "signingTeam": team[0],
        "strictSignatureVerified": True,
        "notarizationAssessed": False,
        "browserExecuted": False,
    }


def main():
    need(platform.system() == "Darwin" and platform.machine() == "arm64",
         "Run only on the disposable native Apple Silicon CI host.")
    work = Path(tempfile.mkdtemp(prefix="chvm-firefox-esr-static-")).resolve(strict=True)
    image, mount = work / "firefox.dmg", work / "image-volume"
    mount.mkdir(mode=0o700)
    try:
        run("/usr/bin/curl", "--proto", "=https", "--fail", "--silent",
            "--show-error", "--max-time", "90", "--max-filesize", SIZE,
            "--output", image, URL, timeout=100)
        need(stat.S_ISREG(image.lstat().st_mode) and image.stat().st_size == SIZE,
             "Unexpected disk image length.")
        with image.open("rb") as body:
            need(hashlib.file_digest(body, "sha256").hexdigest() == SHA256,
                 "Mozilla disk image checksum mismatch.")
        # If attach returns an error after attaching, the finally block still
        # checks association with this exact image. No forced detach or broad cleanup.
        run(HDI, "attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint",
            mount, "-plist", image, timeout=75)
        observed = image_devices(plistlib.loads(run(HDI, "info", "-plist")[0]), image, mount)
        need(observed is not None and observed[1] and os.path.ismount(mount),
             "The expected private volume was not mounted.")
        evidence = inspect(mount)
    finally:
        observed = image_devices(plistlib.loads(run(HDI, "info", "-plist")[0]), image, mount)
        if observed is not None:
            run(HDI, "detach", observed[0], timeout=30)
        observed = image_devices(plistlib.loads(run(HDI, "info", "-plist")[0]), image, mount)
        need(observed is None and not os.path.ismount(mount),
             "Private disk image was not cleanly detached.")
        mount.rmdir()
        image.unlink(missing_ok=True)
        work.rmdir()
    print(json.dumps({
        **evidence, "sha256": SHA256, "bytes": SIZE,
        "hostMacOS": run("/usr/bin/sw_vers", "-productVersion")[0].decode("ascii").strip(),
        "readOnlyImage": True, "detached": True,
    }))


if __name__ == "__main__":
    main()
