"""Produce a research archive inventory after the caller verifies exact download integrity."""
import hashlib
import json
from pathlib import Path
import plistlib
import re
import runpy
import stat
import struct
import sys
import zipfile

layout = runpy.run_path(str(Path(__file__).with_name("stage-mac-arm-historical-archive.py")))
APP, MAIN, FW = (layout[k] for k in ("APP", "MAIN", "FW"))
ROOT = "chrome-mac"

class InventoryError(ValueError):
    pass


def check(condition, message):
    if not condition:
        raise InventoryError(message)

def parts_of(name):
    check(name.isascii() and 0 < len(name) <= 4096 and all(32 <= ord(c) < 127 for c in name)
          and chr(92) not in name and ":" not in name, "Unexpected archive path")
    parts = name.split("/")
    check(all(p not in ("", ".", "..") and len(p) <= 255 for p in parts), "Unsafe archive path")
    return parts

def inspect(f, milestone, architecture):
    digest = hashlib.file_digest(f, "sha256").hexdigest()
    f.seek(0)
    with zipfile.ZipFile(f) as z:
        entries = z.infolist()
        check(1 <= len(entries) <= 4096 and all(0 <= e.file_size <= 384 * 1024**2 for e in entries)
              and sum(e.file_size for e in entries) <= 1024**3, "Archive exceeds inventory limits")
        index, folded, links, mode0777, missing, unexpected_modes = {}, set(), {}, [], set(), {}
        for entry in entries:
            check(entry.orig_filename == entry.filename, "Truncated member name")
            name = entry.filename.removesuffix("/")
            components = parts_of(name)
            check(name in (ROOT, APP) or name.startswith(APP + "/"), "Member outside app")
            check(name.lower() not in folded, "Case collision")
            folded.add(name.lower())
            mode = entry.external_attr >> 16
            kind = stat.S_IFMT(mode)
            check(kind in (stat.S_IFDIR, stat.S_IFREG, stat.S_IFLNK)
                  and entry.is_dir() == (kind == stat.S_IFDIR)
                  and not mode & 0o7000, "Unsupported ZIP member type or permission")
            if kind == stat.S_IFREG:
                permissions = mode & 0o777
                if permissions not in (0o644, 0o755, 0o777):
                    mode_name = format(permissions, "03o")
                    unexpected_modes.setdefault(mode_name, []).append(name)
                if permissions == 0o777:
                    mode0777.append(name)
            if kind == stat.S_IFLNK:
                check(0 < entry.file_size <= 128, "Oversized symbolic link")
                target = z.read(entry).decode("ascii")
                parts_of(target)
                links[name] = target
            index[name] = (entry, kind, mode)
            for j in range(1, len(components)):
                missing.add("/".join(components[:j]))
        missing.difference_update(index)
        for name in sorted(missing):
            check(name.lower() not in folded, "Case-conflicting implicit parent")
            folded.add(name.lower())
            index[name] = (None, stat.S_IFDIR, 0o700)
        for name in index:
            if "/" in name:
                check(index[name.rsplit("/",1)[0]][1] == stat.S_IFDIR, "Member has non-directory parent")
        try:
            layout["verify_link_graph"](index, links)
        except ValueError:
            raise InventoryError('Unrecognized symbolic link layout') from None

        def regular(name):
            entry = index.get(name)
            check(entry is not None and entry[1] == stat.S_IFREG, "Missing direct identity member")
            return entry[0]

        info = regular(APP + "/Contents/Info.plist")
        check(info.file_size <= 65536, "Oversized bundle plist")
        p = plistlib.loads(z.read(info))
        version = p.get("CFBundleShortVersionString")
        check(isinstance(version,str) and re.fullmatch(fr"{milestone}\.[0-9]+\.[0-9]+\.[0-9]+",version)
              and p.get("CFBundleExecutable") == "Chromium", "Wrong bundle version or executable")
        shader = layout["shader_cache_path"](version, architecture)
        read_only_shader = shader is not None and unexpected_modes == {"444": [shader]}
        if unexpected_modes and not read_only_shader:
            raise InventoryError("Unsupported regular member mode", [], {
                mode: {"count": len(names), "examples": sorted(names)[:4]}
                for mode, names in sorted(unexpected_modes.items())
            })
        # Apple framework conventions permit an unversioned direct leaf or a
        # single-letter Versions directory. Accept only an unambiguous direct
        # regular binary within the exact Chromium framework, then check its CPU.
        direct = [n for n, (_, kind, _) in index.items()
                  if kind == stat.S_IFREG and n.endswith("/Chromium Framework")]
        candidates = {FW + "/Chromium Framework",
                      FW + f"/Versions/{version}/Chromium Framework",
                      APP + f"/Contents/Versions/{version}/Chromium Framework.framework/Chromium Framework",
                      APP + f"/Contents/Versions/{version}/Chromium Framework.framework/Versions/A/Chromium Framework"}
        versioned_alias = re.compile(re.escape(FW) + r"/Versions/[A-Z]/Chromium Framework")
        available = [n for n in direct if n in candidates or versioned_alias.fullmatch(n)]
        if len(available) != 1:
            # Paths are already confined and sanitized by parts_of; expose
            # only Chrome's own finite framework candidate names in CI.
            raise InventoryError("Unrecognized direct framework layout", sorted(direct)[:4])
        framework = available[0]
        cpu = {"x86_64":0x01000007,"arm64":0x0100000C}[architecture]
        for name in (MAIN, framework):
            with z.open(regular(name)) as binary:
                head = binary.read(8)
            check(len(head) == 8 and struct.unpack("<II",head) == (0xFEEDFACF,cpu),
                  "Wrong bundle architecture")
        check(z.testzip() is None, "Failed ZIP member CRC")
        return {
          "sha256":digest,"entries":len(entries),"expanded":sum(e.file_size for e in entries),
          "maxMember":max(e.file_size for e in entries),"files":sum(v[1]==stat.S_IFREG for v in index.values()),
          "version":version,"architecture":architecture,"framework":framework,
          "links":links,"writableFiles":sorted(mode0777),"implicitDirectories":sorted(missing),
          **({"readOnlyShaderCache": True} if read_only_shader else {}),
          "browserExecuted":False,
        }

if __name__ == "__main__":
    milestone = int(sys.argv[2])
    architecture = sys.argv[3]
    check(50 <= milestone <= 200 and architecture in ("arm64","x86_64"), "Invalid archive arguments")
    try:
        with open(sys.argv[1],"rb") as f:
            print(json.dumps(inspect(f,milestone,architecture), separators=(",", ":")))
    except InventoryError as err:
        print(json.dumps({"inventoryFailure": err.args[0],
                          "frameworkCandidates": err.args[1] if len(err.args) > 1 else [],
                          "unexpectedModes": err.args[2] if len(err.args) > 2 else {}}))
    except (ValueError, OSError, TypeError, AttributeError, zipfile.BadZipFile) as err:
        print(json.dumps({"inventoryFailure": type(err).__name__}))
