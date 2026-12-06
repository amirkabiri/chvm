"""Stage a single pinned research ZIP in disposable storage. Never launch it."""
import hashlib
import json
import os
import re
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
from zipfile import ZipFile

PIN = "f0f2d79c2dc6ae7957ee4ffff2b4ffc3dccdcfef7e3df0cedef12755167d9ef1"
SIZE = 116_242_173
APP = "chrome-mac/Chromium.app"
FW = APP + "/Contents/Frameworks/Chromium Framework.framework"
LINKS = {
    FW + "/Versions/Current": "92.0.4506.0",
    **{FW + "/" + name: "Versions/Current/" + name for name in
       ("Resources", "Libraries", "Chromium Framework", "XPCServices", "Helpers")},
}
def need(condition, message):
    if not condition:
        raise ValueError(message)

def stage(archive, output):
    # macOS may report a /var temporary path that resolves under /private/var.
    # Use that same canonical root for writes and the inward-link check.
    output = output.resolve(strict=True)
    # Use the same open file for the digest and parsing. No symlink input paths,
    # no generic archive support, and no writes outside the caller's private stage.
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(archive, flags), "rb") as f:
        observed = os.fstat(f.fileno())
        need(stat.S_ISREG(observed.st_mode) and observed.st_size == SIZE
             and observed.st_uid == os.getuid() and observed.st_nlink == 1,
             "Expected an owned, direct archive of the pinned length")
        need(hashlib.file_digest(f, "sha256").hexdigest() == PIN, "Pinned archive digest mismatch")
        f.seek(0)
        with ZipFile(f) as z:
            entries = z.infolist()
            need(len(entries) == 311 and sum(x.file_size for x in entries) == 258_755_978,
                 "Pinned archive inventory mismatch")
            index, folded, links = {}, set(), {}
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
                need(entry.file_size <= 170 * 1024 * 1024, "Unexpected member size")
                need(entry.is_dir() == (kind == stat.S_IFDIR), "Member type and name disagree")
                if kind == stat.S_IFREG:
                    need((mode & 0o777) in (0o644, 0o755), "Unexpected regular file permissions")
                if kind == stat.S_IFLNK:
                    need(name in LINKS and entry.file_size <= 128, "Unapproved symbolic link")
                    need(z.read(entry) == LINKS[name].encode("ascii"), "Unexpected symbolic link target")
                    links[name] = LINKS[name]
                index[name] = (entry, kind, mode)
            need(links == LINKS, "Missing an expected symbolic link")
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
            need(files == 157, "Unexpected regular file count")
            return app, files, len(links), sum(name.endswith("/_CodeSignature/CodeResources") for name in index)

if __name__ == "__main__":
    need(len(sys.argv) == 2, "Pass only the local exact ZIP")
    with tempfile.TemporaryDirectory(prefix="chvm-arm-882387-owned-") as work:
        app, files, links, resource_seals = stage(Path(sys.argv[1]), Path(work))
        signature = None
        architectures = None
        if sys.platform == "darwin":
            # Also check the direct framework binary, not a framework alias.
            paths = [
                app / "Contents/MacOS/Chromium",
                app / "Contents/Frameworks/Chromium Framework.framework/Versions/92.0.4506.0/Chromium Framework",
            ]
            architectures = []
            for binary in paths:
                result = subprocess.run(
                    ["/usr/bin/lipo", "-archs", str(binary)], capture_output=True,
                    text=True, check=True, timeout=10,
                    env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"},
                )
                archs = result.stdout.split()
                need(archs == ["arm64"], "Unexpected staged Mach-O architecture")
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
        print(json.dumps({
            "archive": "Mac_Arm/882387",
            "files": files,
            "links": links,
            "bundleStaged": True,
            "archiveCodeResourceRecords": resource_seals,
            "mainAndFrameworkArchitectures": architectures,
            "staticSignature": signature,
            "browserExecuted": False,
        }))
