"""Verify two exact first-party Intel Mac snapshots without extracting or running them."""
from base64 import b64decode, b64encode
from dataclasses import dataclass
import hashlib
import json
import plistlib
import stat
import struct
import sys
from tempfile import TemporaryFile
from urllib.request import HTTPRedirectHandler, Request, build_opener
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

APP = "chrome-mac/Chromium.app"
CONTENTS = APP + "/Contents"
MAIN = CONTENTS + "/MacOS/Chromium"
FW = CONTENTS + "/Frameworks/Chromium Framework.framework"


@dataclass(frozen=True)
class Pin:
    original_revision: int
    original_source: str
    original_version: str
    revision: int
    source: str
    version: str
    generation: str
    size: int
    crc32c: str
    sha256: str
    entries: int
    expanded: int
    max_member: int
    files: int


PINS = {
    "m50": Pin(
        378085, "5033045bedc860eaddbd3b5f26b1777de829d83c", "50.0.2661.0",
        375096, "e47204cae975e1fdf0729e3716cabae5564ff6d0", "50.0.2648.0",
        "1455245268202000", 87_171_509, "y4n1LQ==",
        "c1dd9507d9c6384004572b669a4ab0737ec492337fac75c58c7a10930e82d53e",
        368, 268_909_281, 214_501_916, 186,
    ),
    "m80": Pin(
        722274, "c4e8da9871cc266be74481e212f3a5252972509d", "80.0.3987.0",
        716094, "cee36ddab01adb45af0b72dd3f3fe141194cca17", "80.0.3971.0",
        "1574070405848650", 122_218_247, "+SLu3w==",
        "9f8a184620a7bc81d5e7bf48db1b9a531fe09385a8e21656ff674cc130d72b72",
        294, 278_534_445, 183_509_828, 147,
    ),
}


def require(ok, message):
    if not ok:
        raise ValueError(message)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


OPENER = build_opener(NoRedirect())


def open_exact(url):
    response = OPENER.open(Request(url, headers={"Accept-Encoding": "identity"}), timeout=45)
    if response.status != 200 or response.headers.get("Content-Encoding", "identity") != "identity":
        response.close()
        raise ValueError("Expected direct unencoded HTTPS response")
    return response


def source_version(commit):
    url = f"https://chromium.googlesource.com/chromium/src/+/{commit}/chrome/VERSION?format=TEXT"
    with open_exact(url) as response:
        body = response.read(1025)
    require(len(body) <= 1024, "Source version record exceeds bound")
    fields = dict(line.split("=", 1) for line in b64decode(body.strip(), validate=True).decode("ascii").splitlines())
    return ".".join(fields[name] for name in ("MAJOR", "MINOR", "BUILD", "PATCH"))


def crc_table():
    result = []
    for byte in range(256):
        state = byte
        for _ in range(8):
            state = (state >> 1) ^ (0x82F63B78 if state & 1 else 0)
        result.append(state)
    return tuple(result)


CRC = crc_table()


def update_crc(state, packet):
    for byte in packet:
        state = (state >> 8) ^ CRC[(state ^ byte) & 255]
    return state


def download(pin, archive):
    url = (
        "https://commondatastorage.googleapis.com/chromium-browser-snapshots/"
        f"Mac/{pin.revision}/chrome-mac.zip?generation={pin.generation}"
    )
    digest = hashlib.sha256()
    crc, length = 0xFFFFFFFF, 0
    with open_exact(url) as response:
        require(response.headers.get("Content-Length") == str(pin.size), "Object length changed")
        require(response.headers.get("x-goog-generation") == pin.generation, "Object generation changed")
        hashes = ",".join(response.headers.get_all("x-goog-hash", [])).replace(" ", "").split(",")
        require(f"crc32c={pin.crc32c}" in hashes, "Object CRC32C header changed")
        while packet := response.read(min(1 << 20, pin.size + 1 - length)):
            length += len(packet)
            require(length <= pin.size, "Archive exceeded exact bound")
            digest.update(packet)
            crc = update_crc(crc, packet)
            archive.write(packet)
    require(length == pin.size, "Incomplete archive")
    require(digest.hexdigest() == pin.sha256, "Archive SHA-256 mismatch")
    require(b64encode(struct.pack(">I", crc ^ 0xFFFFFFFF)).decode() == pin.crc32c, "Archive CRC32C mismatch")
    archive.seek(0)


def inspect(pin, archive):
    if pin is PINS["m50"]:
        directory = f"{CONTENTS}/Versions/{pin.version}"
        framework = directory + "/Chromium Framework.framework"
        framework_binary = framework + "/Chromium Framework"
        helper = directory + "/Chromium Helper.app/Contents/MacOS/Chromium Helper"
        expected_links = {}
        expected_writable = {
            MAIN, framework_binary, helper, framework + "/Helpers/crashpad_handler",
            framework + "/Libraries/exif.so",
            framework + "/Resources/app_mode_loader.app/Contents/MacOS/app_mode_loader",
        }
    else:
        directory = f"{FW}/Versions/{pin.version}"
        framework_binary = directory + "/Chromium Framework"
        helper = directory + "/Helpers/Chromium Helper (GPU).app/Contents/MacOS/Chromium Helper (GPU)"
        expected_writable = set()
        expected_links = {
            FW + "/Versions/Current": pin.version,
            **{f"{FW}/{name}": f"Versions/Current/{name}" for name in
               ("Chromium Framework", "Helpers", "Internet Plug-Ins", "Libraries", "Resources", "XPCServices")},
        }

    with ZipFile(archive) as bundle:
        entries = bundle.infolist()
        require(len(entries) == pin.entries, "Changed archive entry count")
        require(sum(entry.file_size for entry in entries) == pin.expanded, "Changed expanded size")
        require(max(entry.file_size for entry in entries) == pin.max_member, "Changed largest member")
        index, casefolded, links, writable = {}, set(), {}, set()
        for item in entries:
            name = item.filename.removesuffix("/")
            mode = item.external_attr >> 16
            kind = stat.S_IFMT(mode)
            require(
                item.orig_filename == item.filename and name.isascii()
                and all(32 <= ord(ch) < 127 and ch not in "\\:" for ch in name)
                and all(part not in ("", ".", "..") for part in name.split("/"))
                and (name in ("chrome-mac", APP) or name.startswith(APP + "/")),
                "Unexpected member path",
            )
            require(name.casefold() not in casefolded, "Duplicate or case-conflicting member")
            casefolded.add(name.casefold())
            require(kind in (stat.S_IFDIR, stat.S_IFREG, stat.S_IFLNK) and not mode & 0o7000,
                    "Unexpected member type or special mode")
            require(item.is_dir() == (kind == stat.S_IFDIR), "Member type and name disagree")
            require(not (item.flag_bits & 1) and item.compress_type in (ZIP_STORED, ZIP_DEFLATED),
                    "Unexpected member compression")
            if kind == stat.S_IFLNK:
                require(name in expected_links and item.file_size <= 128, "Unapproved link")
                links[name] = bundle.read(item).decode("ascii")
            elif kind == stat.S_IFREG:
                require(mode & 0o777 in (0o644, 0o755, 0o777), "Unexpected executable or file mode")
                if mode & 0o022:
                    writable.add(name)
            index[name] = (item, kind)

        require(links == expected_links, "Changed exact framework links")
        require(writable == expected_writable, "Changed writable-member inventory")
        require(sum(kind == stat.S_IFREG for _, kind in index.values()) == pin.files, "Changed file count")
        for name in index:
            parent = name.rpartition("/")[0]
            require(not parent or index.get(parent, (None, None))[1] == stat.S_IFDIR, "Missing direct directory parent")

        plist, kind = index[CONTENTS + "/Info.plist"]
        require(kind == stat.S_IFREG and plist.file_size <= 100_000, "Unexpected bundle version record")
        info = plistlib.loads(bundle.read(plist))
        require(info.get("CFBundleExecutable") == "Chromium"
                and info.get("CFBundleShortVersionString") == pin.version, "Unexpected bundle identity")
        for name in (MAIN, framework_binary, helper):
            item, kind = index[name]
            require(kind == stat.S_IFREG, "Expected a direct Mach-O member")
            with bundle.open(item) as member:
                require(member.read(8) == struct.pack("<II", 0xFEEDFACF, 0x01000007),
                        "Expected a thin Intel x86_64 Mach-O header")
    return len(links), len(writable)


def main():
    require(len(sys.argv) == 2 and sys.argv[1] in PINS, "Select one reviewed alternate: m50 or m80")
    require(update_crc(0xFFFFFFFF, b"123456789") ^ 0xFFFFFFFF == 0xE3069283, "CRC32C self-check failed")
    pin = PINS[sys.argv[1]]
    require(source_version(pin.original_source) == pin.original_version, "Original source version mismatch")
    require(source_version(pin.source) == pin.version, "Alternate source version mismatch")
    require(pin.version.split(".")[0] == pin.original_version.split(".")[0]
            and pin.version != pin.original_version, "Expected a distinct version in the same milestone")
    with TemporaryFile() as archive:
        download(pin, archive)
        links, writable = inspect(pin, archive)
    print(json.dumps({
        "original": {"revision": pin.original_revision, "version": pin.original_version, "source": pin.original_source},
        "alternate": {"revision": pin.revision, "version": pin.version, "source": pin.source},
        "generation": pin.generation, "archiveBytes": pin.size, "crc32c": pin.crc32c, "sha256": pin.sha256,
        "entries": pin.entries, "expandedBytes": pin.expanded, "links": links, "historicalWritableFiles": writable,
        "inspectedMachO": {"architecture": "x86_64", "members": 3},
        "extracted": False, "browserExecuted": False, "translationTested": False,
    }, sort_keys=True))


if __name__ == "__main__":
    main()
