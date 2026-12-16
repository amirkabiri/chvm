"""Test-only static proof of one official Apple Silicon Chrome for Testing build."""
import hashlib
import json
import os
import platform
import plistlib
import stat
import subprocess
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory

VERSION = "138.0.7204.168"
REVISION = "1465706"
GENERATION = "1753142969722063"
ARCHIVE_BYTES = 161_562_442
ARCHIVE_SHA256 = "20d33a018364326af432590e58a1593e65adc36f46541f902521a1e520ececb2"
PLATFORM = "mac-arm64"
ROOT = "chrome-mac-arm64"
APP = ROOT + "/Google Chrome for Testing.app"
FW = APP + "/Contents/Frameworks/Google Chrome for Testing Framework.framework"
GOOGLE_URL = (
    "https://storage.googleapis.com/chrome-for-testing-public/"
    f"{VERSION}/{PLATFORM}/{ROOT}.zip"
)
MANIFEST = f"https://googlechromelabs.github.io/chrome-for-testing/{VERSION}.json"
OBJECT = urllib.parse.quote(f"{VERSION}/{PLATFORM}/{ROOT}.zip", safe="")
PINNED_MEDIA = (
    "https://storage.googleapis.com/download/storage/v1/b/chrome-for-testing-public/o/"
    f"{OBJECT}?alt=media&generation={GENERATION}"
)
COMPANIONS = {
    f"{ROOT}/ABOUT",
    f"{ROOT}/PrivacySandboxAttestationsPreloaded/manifest.json",
    f"{ROOT}/PrivacySandboxAttestationsPreloaded/privacy-sandbox-attestations.dat",
    f"{ROOT}/resources/accessibility/reading_mode_gdocs_helper/content.js",
    f"{ROOT}/resources/accessibility/reading_mode_gdocs_helper/gdocs_script.js",
    f"{ROOT}/resources/accessibility/reading_mode_gdocs_helper_manifest.json",
}
BUNDLE_ID = "com.google.chrome.for.testing"
# Product ID: Chromium docs/mac/flavors_of_chrome.md. Google Team ID:
# https://github.com/google/santa/blob/main/docs/concepts/rules.md#signing-id-rules
# Apple TN3127 defines the Developer ID issuer and leaf certificate OIDs.
SIGNER = (
    "anchor apple generic"
    " and certificate 1[field.1.2.840.113635.100.6.2.6] exists"
    " and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
    ' and certificate leaf[subject.OU] = "EQHXZ8M8AV"'
)


def require(valid, reason):
    if not valid:
        raise ValueError(reason)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


OPENER = urllib.request.build_opener(NoRedirect())


def open_exact(url):
    request = urllib.request.Request(url, headers={"Accept-Encoding": "identity"})
    response = OPENER.open(request, timeout=75)
    if response.status != 200 or response.geturl() != url or response.headers.get(
        "Content-Encoding", "identity"
    ) != "identity":
        response.close()
        raise ValueError("Unexpected response for pinned origin")
    return response


def verify_origin(archive):
    with open_exact(MANIFEST) as response:
        raw = response.read(65_537)
    require(len(raw) <= 65_536, "Manifest exceeded expected bound")
    manifest = json.loads(raw)
    require(
        manifest["version"] == VERSION
        and manifest["revision"] == REVISION
        and [
            row["url"] for row in manifest["downloads"]["chrome"] if row["platform"] == PLATFORM
        ] == [GOOGLE_URL],
        "Exact Chrome/mac-arm64 manifest entry changed",
    )
    digest, seen = hashlib.sha256(), 0
    with open_exact(PINNED_MEDIA) as response:
        require(
            response.headers.get("x-goog-generation") == GENERATION
            and response.headers.get("Content-Length") == str(ARCHIVE_BYTES),
            "Unexpected archive object metadata",
        )
        with archive.open("xb") as file:
            while block := response.read(min(1 << 20, ARCHIVE_BYTES + 1 - seen)):
                seen += len(block)
                require(seen <= ARCHIVE_BYTES, "Archive exceeded pinned length")
                digest.update(block)
                file.write(block)
    require(seen == ARCHIVE_BYTES and digest.hexdigest() == ARCHIVE_SHA256, "Archive pin mismatch")
    print(f"Verified Google object generation {GENERATION}; SHA-256 {ARCHIVE_SHA256}", flush=True)


def inspect_members(bundle):
    entries = bundle.infolist()
    require(
        len(entries) == 321 and sum(e.file_size for e in entries) == 329_285_184,
        "Unexpected archive inventory",
    )
    members, folded, links = {}, set(), {}
    companions = set()
    for entry in entries:
        path = entry.filename.removesuffix("/")
        mode = entry.external_attr >> 16
        kind = stat.S_IFMT(mode)
        require(
            entry.filename == entry.orig_filename
            and path.isascii()
            and all(32 <= ord(c) < 127 and c not in "\\:" for c in path)
            and all(piece not in ("", ".", "..") for piece in path.split("/"))
            and (path == ROOT or path.startswith(ROOT + "/"))
            and path.casefold() not in folded,
            "Unsafe or duplicate archive path",
        )
        folded.add(path.casefold())
        require(
            kind in (stat.S_IFDIR, stat.S_IFREG, stat.S_IFLNK)
            and entry.is_dir() == (kind == stat.S_IFDIR)
            and not (mode & 0o7000)
            and not (entry.flag_bits & 1)
            and entry.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED),
            "Unsupported archive member",
        )
        if kind == stat.S_IFREG:
            require(mode & 0o777 in (0o644, 0o755), "Unexpected archived file mode")
            if not path.startswith(APP + "/"):
                companions.add(path)
        elif kind == stat.S_IFLNK:
            parent, _, leaf = path.rpartition("/")
            if path == f"{FW}/Versions/Current":
                target = VERSION
            else:
                require(parent == FW and leaf in (
                    "Google Chrome for Testing Framework", "Helpers", "Internet Plug-Ins",
                    "Libraries", "Resources", "XPCServices",
                ), "Unexpected framework link location")
                target = f"Versions/Current/{leaf}"
            require(
                entry.file_size == len(target) and bundle.read(entry) == target.encode("ascii"),
                "Unexpected framework link target",
            )
            links[path] = target
        members[path] = (entry, kind, mode & 0o777)

    require(companions == COMPANIONS and len(links) == 5, "Unexpected companion or link set")
    for path in members:
        parent = path.rpartition("/")[0]
        while parent:
            require(members.get(parent, (None, stat.S_IFDIR, 0))[1] == stat.S_IFDIR,
                    "Archive member descends through a non-directory")
            parent = parent.rpartition("/")[0]
    return members, links


def stage_exact(archive, destination):
    # The independently observed digest is mandatory before any ZIP member is
    # read. This is an exact-artifact test, not a generic package extractor.
    with zipfile.ZipFile(archive) as bundle:
        members, links = inspect_members(bundle)
        for path, (entry, kind, mode) in members.items():
            target = destination / path
            if kind == stat.S_IFDIR:
                target.mkdir(parents=True, exist_ok=True)
            elif kind == stat.S_IFREG:
                target.parent.mkdir(parents=True, exist_ok=True)
                count = 0
                with bundle.open(entry) as source, target.open("xb") as file:
                    while part := source.read(1 << 20):
                        count += len(part)
                        require(count <= entry.file_size, "ZIP member exceeded its length")
                        file.write(part)
                    os.fchmod(file.fileno(), mode)
                require(count == entry.file_size, "Incomplete ZIP member")
        for path, value in links.items():
            target = destination / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.symlink_to(value)
        root = (destination / APP).resolve(strict=True)
        for path, value in links.items():
            target = destination / path
            require(os.readlink(target) == value and target.resolve(strict=True).is_relative_to(root),
                    "Framework link no longer refers inside the app")
        for path in COMPANIONS:
            require(stat.S_ISREG((destination / path).lstat().st_mode), "Companion not preserved")
        require(sum(1 for path in destination.rglob("*") if not path.is_dir() or path.is_symlink())
                == sum(kind != stat.S_IFDIR for _, kind, _ in members.values()), "Staged inventory mismatch")


def verify_app(destination):
    app = destination / APP
    with (app / "Contents/Info.plist").open("rb") as file:
        info = plistlib.load(file)
    require(
        info.get("CFBundleIdentifier") == BUNDLE_ID
        and info.get("CFBundleShortVersionString") == VERSION
        and info.get("CFBundleExecutable") == "Google Chrome for Testing",
        "Unexpected bundle plist identity",
    )
    # Verify the sealed bundle and nested code first; then apply the explicitly
    # trusted Developer ID team and exact Chrome for Testing signing ID.
    cmd = ["/usr/bin/codesign", "--verify", "--strict", "--all-architectures"]
    subprocess.run([*cmd, "--deep", str(app)], check=True, timeout=60)
    test_id = lambda identifier: f'-R={SIGNER} and identifier "{identifier}"'
    subprocess.run([*cmd, test_id(BUNDLE_ID), str(app)], check=True, timeout=30)
    wrong = subprocess.run([*cmd, test_id("com.google.Chrome"), str(app)],
                           capture_output=True, text=True, timeout=30)
    require(wrong.returncode > 0 and "failed to satisfy code requirement" in wrong.stderr,
            "Different Chrome signing ID did not fail as a requirement mismatch")

    fw = destination / FW / "Versions" / VERSION
    binaries = [app / "Contents/MacOS/Google Chrome for Testing", fw / "Google Chrome for Testing Framework"]
    for variant in ("GPU", "Renderer"):
        name = f"Google Chrome for Testing Helper ({variant})"
        binaries.append(fw / "Helpers" / (name + ".app") / "Contents/MacOS" / name)
    for binary in binaries:
        require(stat.S_ISREG(binary.lstat().st_mode), "Selected Mach-O is not a direct file")
        arch = subprocess.check_output(["/usr/bin/lipo", "-archs", str(binary)], text=True, timeout=30)
        require(arch.split() == ["arm64"], "Unexpected native architecture")
    print(f"Verified {VERSION} Apple Developer ID signature, exact signing ID, and four ARM64 binaries.")
    print("Preserved six companion files and five framework links. Nothing launched.")


def main():
    require(platform.system() == "Darwin" and platform.machine() == "arm64", "Native macOS ARM64 required")
    os.umask(0o077)
    with TemporaryDirectory(prefix="chvm-cft-mac-static-") as work:
        root = Path(work)
        archive, destination = root / "source.zip", root / "staging"
        destination.mkdir(mode=0o700)
        verify_origin(archive)
        stage_exact(archive, destination)
        verify_app(destination)


if __name__ == "__main__":
    main()
