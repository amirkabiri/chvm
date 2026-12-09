"""Stage a single pinned research ZIP in disposable storage. Never launch it."""
from contextlib import contextmanager
from dataclasses import dataclass
import hashlib
import json
import os
import plistlib
import re
from pathlib import Path
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
from zipfile import ZipFile

APP = "chrome-mac/Chromium.app"
FW = APP + "/Contents/Frameworks/Chromium Framework.framework"
ARM92_LINKS = {
    FW + "/Versions/Current": "92.0.4506.0",
    **{FW + "/" + name: "Versions/Current/" + name for name in
       ("Resources", "Libraries", "Chromium Framework", "XPCServices", "Helpers")},
}
CONTENTS = APP + "/Contents"
MAIN = CONTENTS + "/MacOS/Chromium"
INTEL50_FRAMEWORK = CONTENTS + "/Versions/50.0.2661.0/Chromium Framework.framework"

@dataclass(frozen=True)
class Archive:
    identifier: str
    sha256: str
    size: int
    entries: int
    expanded: int
    max_member: int
    files: int
    version: str
    architecture: str
    framework: str
    links: dict[str, str]
    archived_writable_files: frozenset[str] = frozenset()

ARM92 = Archive(
    "Mac_Arm/882387", "f0f2d79c2dc6ae7957ee4ffff2b4ffc3dccdcfef7e3df0cedef12755167d9ef1",
    116_242_173, 311, 258_755_978, 170 * 1024 * 1024, 157, "92.0.4506.0", "arm64",
    FW + "/Versions/92.0.4506.0/Chromium Framework", ARM92_LINKS,
)
INTEL50 = Archive(
    "Mac/378085", "d5c13c6a4da0c66eeb970db4769dcf277e14c74d57e4231046f5bfe9dc6b8ec5",
    87_036_631, 368, 269_092_117, 214_324_048, 186, "50.0.2661.0", "x86_64",
    INTEL50_FRAMEWORK + "/Chromium Framework", {},
    frozenset({
        MAIN, INTEL50_FRAMEWORK + "/Chromium Framework",
        INTEL50_FRAMEWORK + "/Helpers/crashpad_handler",
        INTEL50_FRAMEWORK + "/Libraries/exif.so",
        INTEL50_FRAMEWORK + "/Resources/app_mode_loader.app/Contents/MacOS/app_mode_loader",
        CONTENTS + "/Versions/50.0.2661.0/Chromium Helper.app/Contents/MacOS/Chromium Helper",
    }),
)

ARM108 = Archive(
    "Mac_Arm/1048383", "1a51ad0edb777ffd4e59d3dbf0340b7c0fa08e26cc4ffa1e13c13f49fe947a9d",
    118_730_187, 309, 258_295_350, 172_288_240, 157, "108.0.5306.0", "arm64",
    FW + "/Versions/108.0.5306.0/Chromium Framework",
    {
        FW + "/Versions/Current": "108.0.5306.0",
        **{FW + "/" + name: "Versions/Current/" + name for name in
           ("Resources", "Libraries", "Chromium Framework", "Helpers")},
    },
)

def need(condition, message):
    if not condition:
        raise ValueError(message)

def stage(archive, output, pin):
    # macOS may report a /var temporary path that resolves under /private/var.
    # Use that same canonical root for writes and the inward-link check.
    output = output.resolve(strict=True)
    # Use the same open file for the digest and parsing. No symlink input paths,
    # no generic archive support, and no writes outside the caller's private stage.
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(archive, flags), "rb") as f:
        observed = os.fstat(f.fileno())
        need(stat.S_ISREG(observed.st_mode) and observed.st_size == pin.size
             and observed.st_uid == os.getuid() and observed.st_nlink == 1,
             "Expected an owned, direct archive of the pinned length")
        need(hashlib.file_digest(f, "sha256").hexdigest() == pin.sha256, "Pinned archive digest mismatch")
        f.seek(0)
        with ZipFile(f) as z:
            entries = z.infolist()
            need(len(entries) == pin.entries and sum(x.file_size for x in entries) == pin.expanded,
                 "Pinned archive inventory mismatch")
            index, folded, links, archived_writable = {}, set(), {}, set()
            for entry in entries:
                need(entry.orig_filename == entry.filename, "Archive member name was normalized")
                name = entry.filename.removesuffix("/")
                parts = name.split("/")
                mode = entry.external_attr >> 16
                kind = stat.S_IFMT(mode)
                need(name.isascii() and not any(ord(c) < 32 or ord(c) == 127 for c in name)
                     and "\\" not in name and ":" not in name
                     and not any(p in ("", ".", "..") for p in parts)
                     and (name in ("chrome-mac", APP) or name.startswith(APP + "/")),
                     "Unexpected archive member path")
                need(name.casefold() not in folded, "Duplicate or case-conflicting archive member")
                folded.add(name.casefold())
                need(kind in (stat.S_IFDIR, stat.S_IFREG, stat.S_IFLNK) and not mode & 0o7000,
                     "Unexpected member type or special mode")
                need(entry.file_size <= pin.max_member, "Unexpected member size")
                need(entry.is_dir() == (kind == stat.S_IFDIR), "Member type and name disagree")
                if kind == stat.S_IFREG:
                    if name in pin.archived_writable_files and (mode & 0o777) == 0o777:
                        archived_writable.add(name)
                        # The historical ZIP uses 0777 for these exact files.
                        # Preserve execution bits but do not grant group/other write access.
                        mode &= ~0o022
                    need((mode & 0o777) in (0o644, 0o755), "Unexpected regular file permissions")
                if kind == stat.S_IFLNK:
                    need(name in pin.links and entry.file_size <= 128, "Unapproved symbolic link")
                    need(z.read(entry) == pin.links[name].encode("ascii"), "Unexpected symbolic link target")
                    links[name] = pin.links[name]
                index[name] = (entry, kind, mode)
            need(links == pin.links, "Missing an expected symbolic link")
            need(archived_writable == pin.archived_writable_files, "Unexpected writable-member inventory")
            need(sum(v[1] == stat.S_IFREG for v in index.values()) == pin.files,
                 "Unexpected regular file count")
            if pin == ARM108:
                # The exact M108 ZIP omits only its top-level directory.
                # All descendants must still have exact-case direct parents.
                need("chrome-mac" not in folded, "Unexpected explicit M108 root")
                index["chrome-mac"] = (None, stat.S_IFDIR, 0o755)
            for name in index:
                parent = Path(name).parent
                while parent != Path("."):
                    entry = index.get(parent.as_posix())
                    need(entry is not None and entry[1] == stat.S_IFDIR,
                         "Member lacks an exact-case directory parent")
                    parent = parent.parent

            for name, (entry, kind, mode) in sorted(index.items(),
                    key=lambda row: (row[0].count("/"), row[0])):
                target = output.joinpath(*name.split("/"))
                if kind == stat.S_IFDIR:
                    target.mkdir(mode=0o700, exist_ok=True)
                elif kind == stat.S_IFREG:
                    with z.open(entry) as part, target.open("xb") as out:
                        shutil.copyfileobj(part, out)
                    need(target.stat().st_size == entry.file_size, "Incomplete member copy")
                    target.chmod(mode & 0o777)
            for name, dest in links.items():
                target = output.joinpath(*name.split("/"))
                target.symlink_to(dest)
            app = output.joinpath(*APP.split("/"))
            for name in links:
                need(output.joinpath(*name.split("/")).resolve(strict=True).is_relative_to(app),
                     "Link resolves outside staged bundle")
            files = sum(v[1] == stat.S_IFREG for v in index.values())
            if pin in (INTEL50, ARM108):
                with (app / "Contents/Info.plist").open("rb") as info:
                    need(plistlib.load(info)["CFBundleShortVersionString"] == pin.version,
                         "Unexpected Chrome bundle version")
                cpu = 0x01000007 if pin.architecture == 'x86_64' else 0x0100000C
                for name in (MAIN, pin.framework):
                    with (output / name).open("rb") as binary:
                        need(struct.unpack("<II", binary.read(8)) == (0xFEEDFACF, cpu),
                             f"Expected a thin {pin.architecture} Mach-O header")
            return app, files, len(links), sum(name.endswith("/_CodeSignature/CodeResources") for name in index)

@contextmanager
def private_stage(keep):
    # Use a private generated directory, not a caller-supplied destination.
    work = tempfile.mkdtemp(prefix="chvm-mac-historical-owned-")
    completed = False
    try:
        yield work
        completed = True
    finally:
        if not keep or not completed:
            shutil.rmtree(work)


if __name__ == "__main__":
    args = sys.argv[1:]
    selection = {"--intel-m50": INTEL50, "--arm-m108-control": ARM108}
    pin = selection[args.pop(0)] if args and args[0] in selection else ARM92
    keep = args[:1] == ["--keep-staged"]
    if keep:
        args = args[1:]
    need(len(args) == 1 and not args[0].startswith("-"),
         "Pass [--intel-m50|--arm-m108-control] [--keep-staged] and the local exact ZIP")
    with private_stage(keep) as work:
        app, files, links, resource_seals = stage(Path(args[0]), Path(work), pin)
        signature = None
        architectures = None
        if sys.platform == "darwin":
            # Also check the direct framework binary, not a framework alias.
            root = Path(work).resolve()
            paths = [root / MAIN, root / pin.framework]
            architectures = []
            for binary in paths:
                result = subprocess.run(
                    ["/usr/bin/lipo", "-archs", str(binary)], capture_output=True,
                    text=True, check=True, timeout=10,
                    env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"},
                )
                archs = result.stdout.split()
                need(archs == [pin.architecture], "Unexpected staged Mach-O architecture")
                architectures.append(archs)
            # Static macOS signature verification only; never re-sign, change
            # quarantine, or execute a binary from the staged application.
            def inspect_signature(path, deep=False):
                options = ["--deep"] if deep else []
                check = subprocess.run(
                    ["/usr/bin/codesign", "--verify", "--strict", *options, str(path)],
                    capture_output=True, text=True, timeout=45,
                    env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"},
                )
                output = check.stderr.lower()
                patterns = {
                    "unsigned": ("not signed at all",),
                    "resource-seal": ("sealed resource", "resource envelope", "unsealed contents"),
                    "bundle-layout": ("bundle format", "bundle format unrecognized"),
                    "signature-invalid": ("invalid signature", "signature is invalid"),
                }
                reason = None
                diagnostic = None
                if check.returncode:
                    reason = next((kind for kind, phrases in patterns.items()
                                   if any(message in output for message in phrases)), "other")
                    # Keep only one bounded diagnostic with runner paths removed.
                    prefix = str(path) + ": "
                    for line in check.stderr.splitlines():
                        if line.startswith(prefix):
                            diagnostic = line.removeprefix(prefix)
                            diagnostic = diagnostic.replace(str(Path(work).resolve()), "<stage>")
                            diagnostic = re.sub(r"/[^ \"\t]+", "<path>", diagnostic)
                            diagnostic = "".join(c for c in diagnostic if " " <= c <= "~")[:180]
                            break
                return {"verified": check.returncode == 0, "returnCode": check.returncode,
                        "reason": reason, "diagnostic": diagnostic}

            signature = {
                "bundle": inspect_signature(app, deep=True),
                "main": inspect_signature(paths[0]),
                "framework": inspect_signature(paths[1]),
            }
        result = {
            "archive": pin.identifier,
            "files": files,
            "links": links,
            "bundleStaged": True,
            "archiveCodeResourceRecords": resource_seals,
            "mainAndFrameworkArchitectures": architectures,
            "staticSignature": signature,
            "browserExecuted": False,
        }
        if keep:
            result["stagedBundle"] = str(app)
    print(json.dumps(result))

