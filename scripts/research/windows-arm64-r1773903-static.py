#!/usr/bin/env python3
"""Read only the exact Chromium r1773903 Windows ARM64 archive as data."""
import base64
import ctypes
import hashlib
import io
import os
from pathlib import Path
import stat
import struct
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile

PIN = "https://storage.googleapis.com/download/storage/v1/b/chromium-browser-snapshots/o/Win_Arm64%2F1773903%2Fchrome-win.zip?alt=media&generation=1797381607952516"
GENERATION = "1797381607952516"
ARCHIVE_BYTES = 457401232
MD5 = "7FmHEQ/ZkbzvCkU0JUY4eQ=="
SHA256 = "e4ff35e8b4df2a97faf1fe139c39565b7dbdb8296f173284b86b789b27654a68"
FILE_VERSION = (162, 0, 8220, 0)
MACHINE_ARM64 = 0xAA64
PE32_PLUS = 0x20B
CORE = ("chrome-win/chrome.exe", "chrome-win/chrome.dll", "chrome-win/chrome_elf.dll")
MEMBER_COUNT = 259
EXE_CAP = 16 << 20


class Refused(Exception):
    pass


def need(ok, fixed_code):
    if not ok:
        raise Refused(fixed_code)


def unpack(fmt, data, at):
    length = struct.calcsize(fmt)
    need(0 <= at <= len(data) and length <= len(data) - at, "field-bounds")
    return struct.unpack_from(fmt, data, at)


def exact_read(stream, file_size, at, size):
    need(0 <= at <= file_size and 0 <= size <= file_size - at, "image-bounds")
    stream.seek(at)
    data = stream.read(size)
    need(len(data) == size, "short-image-read")
    return data


def pe_headers(stream, file_size):
    dos = exact_read(stream, file_size, 0, 64)
    need(dos[:2] == b"MZ", "dos-identity")
    pe_at, = unpack("<I", dos, 60)
    need(64 <= pe_at <= 1 << 20, "pe-offset")
    coff = exact_read(stream, file_size, pe_at, 24)
    need(coff[:4] == b"PE\0\0", "pe-identity")
    machine, count = unpack("<HH", coff, 4)
    optional_size, = unpack("<H", coff, 20)
    need(machine == MACHINE_ARM64 and 1 <= count <= 96 and 112 <= optional_size <= 512,
         "native-pe-coff")
    optional = exact_read(stream, file_size, pe_at + 24, optional_size)
    need(unpack("<H", optional, 0)[0] == PE32_PLUS, "pe32-plus")
    sections = exact_read(stream, file_size, pe_at + 24 + optional_size, count * 40)
    return optional, sections


def version_from_exe(exe):
    optional, sections = pe_headers(io.BytesIO(exe), len(exe))
    need(unpack("<I", optional, 108)[0] >= 3, "no-resource-directory")
    resource_rva, resource_size = unpack("<II", optional, 112 + 2 * 8)
    need(resource_rva > 0 and 16 <= resource_size <= 8 << 20, "resource-bound")
    raw_matches = []
    for off in range(0, len(sections), 40):
        _, virtual_address, raw_size, file_offset = unpack("<IIII", sections, off + 8)
        delta = resource_rva - virtual_address
        if 0 <= delta <= raw_size and resource_size <= raw_size - delta:
            raw_matches.append(file_offset + delta)
    need(len(raw_matches) == 1, "resource-raw-mapping")
    resources = exact_read(io.BytesIO(exe), len(exe), raw_matches[0], resource_size)

    def entries(offset):
        need(offset % 4 == 0, "resource-directory-alignment")
        named, numeric = unpack("<HH", resources, offset + 12)
        need(0 < named + numeric <= 256, "resource-entry-count")
        rows = [unpack("<II", resources, offset + 16 + i * 8) for i in range(named + numeric)]
        need(len({key for key, _ in rows}) == len(rows), "resource-duplicate-id")
        return rows

    def children(rows, want_directory):
        need(len(rows) <= 32, "version-variant-count")
        bit = 0x80000000
        need(all(0 <= key <= 65535 and bool(value & bit) == want_directory
                 for key, value in rows), "version-tree-type")
        return [value & (bit - 1) for _, value in rows]

    found = [row for row in entries(0) if row[0] == 16]  # Windows RT_VERSION.
    need(len(found) == 1, "missing-version-resource")
    section_dir, = children(found, True)
    ids = children(entries(section_dir), True)
    languages = [i for version_id in ids for i in children(entries(version_id), False)]
    need(0 < len(languages) <= 32, "version-language-count")
    versions = []
    for data_entry in languages:
        need(data_entry % 4 == 0, "version-entry-alignment")
        rva, size, _, reserved = unpack("<IIII", resources, data_entry)
        at = rva - resource_rva
        need(reserved == 0 and 64 <= size <= 65536 and 0 <= at <= len(resources)
             and size <= len(resources) - at, "version-data-bounds")
        version = resources[at:at + size]
        total, fixed_len, value_type = unpack("<HHH", version, 0)
        key = "VS_VERSION_INFO\0".encode("utf-16le")
        fixed_at = (6 + len(key) + 3) & ~3
        need(fixed_at + 52 <= total <= len(version) and fixed_len == 52 and value_type == 0
             and version[6:6 + len(key)] == key, "version-info-root")
        ident, structure, ms, ls = unpack("<IIII", version, fixed_at)
        need(ident == 0xFEEF04BD and structure == 0x00010000, "fixed-version-signature")
        versions.append((ms >> 16, ms & 0xFFFF, ls >> 16, ls & 0xFFFF))
    need(all(version == FILE_VERSION for version in versions), "fixed-file-version")
    return FILE_VERSION


def native_interpreter():
    need(os.name == "nt" and sys.platform == "win32", "windows-only")
    from ctypes import wintypes
    system = ctypes.WinDLL("kernel32", use_last_error=True)
    system.GetCurrentProcess.restype = wintypes.HANDLE
    query = system.IsWow64Process2
    query.restype = wintypes.BOOL
    query.argtypes = (wintypes.HANDLE, ctypes.POINTER(ctypes.c_ushort), ctypes.POINTER(ctypes.c_ushort))
    process, host = ctypes.c_ushort(), ctypes.c_ushort()
    need(query(system.GetCurrentProcess(), ctypes.byref(process), ctypes.byref(host)) != 0
         and (process.value, host.value) == (0, MACHINE_ARM64), "native-arm64-required")
    with open(sys.executable, "rb") as interpreter:
        pe_headers(interpreter, os.fstat(interpreter.fileno()).st_size)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise Refused("archive-redirect")


def download_exact(target):
    request = urllib.request.Request(PIN, headers={"Accept-Encoding": "identity"}, method="GET")
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    sha, md5 = hashlib.sha256(), hashlib.md5(usedforsecurity=False)
    deadline = time.monotonic() + 140
    total = 0
    with client.open(request, timeout=16) as response:
        need(response.status == 200 and response.url == PIN, "archive-source")
        need(response.headers.get_all("x-goog-generation") == [GENERATION]
             and response.headers.get_all("Content-Length") == [str(ARCHIVE_BYTES)]
             and response.headers.get_all("Content-Encoding") in (None, ["identity"])
             and response.headers.get_all("Content-Range") is None, "archive-header")
        with target.open("xb") as scratch:
            while True:
                need(time.monotonic() < deadline, "archive-timeout")
                chunk = response.read1(min(1 << 20, ARCHIVE_BYTES - total + 1))
                if not chunk:
                    break
                total += len(chunk)
                need(total <= ARCHIVE_BYTES and scratch.write(chunk) == len(chunk), "archive-length")
                sha.update(chunk)
                md5.update(chunk)
    need(total == ARCHIVE_BYTES and sha.hexdigest() == SHA256
         and base64.b64encode(md5.digest()).decode("ascii") == MD5, "archive-digest")


def verify_archive(path):
    with zipfile.ZipFile(path, "r") as archive:
        rows = archive.infolist()
        need(len(rows) == MEMBER_COUNT and sum(i.file_size for i in rows) <= 3 << 30,
             "archive-inventory-shape")
        admitted = {}
        folded = set()
        for row in rows:
            name = row.orig_filename.rstrip("/")
            parts = name.split("/")
            kind = stat.S_IFMT(row.external_attr >> 16)
            need(row.orig_filename == row.filename and all(32 <= ord(ch) < 127 for ch in name)
                 and parts[0] == "chrome-win" and all(p not in ("", ".", "..") for p in parts)
                 and "\\" not in name and ":" not in name and name.casefold() not in folded
                 and not (row.flag_bits & 1)
                 and kind in (0, stat.S_IFDIR if row.is_dir() else stat.S_IFREG), "archive-member")
            folded.add(name.casefold())
            admitted[name] = row
        for name in admitted:
            parts = name.split("/")
            for depth in range(1, len(parts)):
                parent = admitted.get("/".join(parts[:depth]))
                need(parent is None or parent.is_dir(), "archive-parent-type")
        for name in CORE:
            row = admitted.get(name)
            need(row is not None and not row.is_dir(), "missing-core-image")
            with archive.open(row, "r") as image:
                pe_headers(image, row.file_size)
        target = admitted[CORE[0]]
        need(64 <= target.file_size <= EXE_CAP, "version-exe-bound")
        with archive.open(target, "r") as stream:
            exe = stream.read(EXE_CAP + 1)
        need(len(exe) == target.file_size, "version-exe-size")
        version_from_exe(exe)


def qualify():
    native_interpreter()  # No archive request on an emulated/unsupported host.
    self_test()
    root = Path(os.environ["RUNNER_TEMP"])
    attrs = root.lstat().st_file_attributes
    need(root.is_absolute() and root.is_dir()
         and not (attrs & stat.FILE_ATTRIBUTE_REPARSE_POINT), "scratch-root")
    directory = Path(tempfile.mkdtemp(prefix="chvm-win-arm64-static-", dir=root))
    target = directory / "archive.zip"
    try:
        download_exact(target)
        verify_archive(target)
    finally:
        try:
            target.unlink(missing_ok=True)
        finally:
            directory.rmdir()  # Never recursive; a foreign entry leaves the test failed.
    print("r1773903: native Windows ARM64 interpreter, exact archive digests, 259 members,"
          " three ARM64 PE32+ headers, chrome.exe fixed file version 162.0.8220.0."
          " No browser execution or signing claim.")


def synthetic_pe():
    exe = bytearray(1024)
    exe[:2] = b"MZ"
    struct.pack_into("<I", exe, 60, 128)
    exe[128:132] = b"PE\0\0"
    struct.pack_into("<HH", exe, 132, MACHINE_ARM64, 1)
    struct.pack_into("<H", exe, 148, 240)
    struct.pack_into("<H", exe, 152, PE32_PLUS)
    struct.pack_into("<I", exe, 152 + 108, 16)
    struct.pack_into("<II", exe, 152 + 128, 4096, 512)
    struct.pack_into("<IIII", exe, 152 + 240 + 8, 512, 4096, 512, 512)
    for offset, tag, value in ((0, 16, 0x80000020), (32, 1, 0x80000040), (64, 1033, 96)):
        struct.pack_into("<HHII", exe, 512 + offset + 12, 0, 1, tag, value)
    struct.pack_into("<IIII", exe, 512 + 96, 4096 + 128, 92, 0, 0)
    at = 512 + 128
    struct.pack_into("<HHH", exe, at, 92, 52, 0)
    key = "VS_VERSION_INFO\0".encode("utf-16le")
    exe[at + 6:at + 6 + len(key)] = key
    struct.pack_into("<IIII", exe, at + 40, 0xFEEF04BD, 0x00010000, 162 << 16, 8220 << 16)
    return exe


def self_test():
    exe = synthetic_pe()
    need(version_from_exe(exe) == FILE_VERSION, "synthetic-positive")
    for fmt, offset, value in (("<H", 132, 0x8664), ("<H", 152, 0x10B),
                               ("<I", 152 + 128, 0), ("<I", 512 + 96, 0xFFFFFFFF),
                               ("<I", 512 + 128 + 40, 0), ("<I", 512 + 128 + 52, 8221 << 16)):
        wrong = bytearray(exe)
        struct.pack_into(fmt, wrong, offset, value)
        try:
            version_from_exe(wrong)
        except Refused:
            pass
        else:
            raise Refused("synthetic-negative-admitted")
    def archive_control(replacement=None):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as archive:
            for name in CORE:
                archive.writestr(name, exe)
            for n in range(MEMBER_COUNT - len(CORE)):
                name = replacement if n == 0 and replacement else f"chrome-win/inert-{n}"
                archive.writestr(name, b"")
        return buf

    verify_archive(archive_control())
    for bad_name in ("chrome-win/../inert", "chrome-win/CHROME.EXE", "chrome-win"):
        try:
            verify_archive(archive_control(bad_name))
        except Refused:
            pass
        else:
            raise Refused("synthetic-member-negative-admitted")
    print("Inert PE resource and archive controls passed.")


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["--self-test"]:
            self_test()
        elif not sys.argv[1:]:
            qualify()
        else:
            raise Refused("fixture-mode")
    except Refused as exc:
        raise SystemExit("static qualification refused: " + str(exc)) from None
    except (OSError, EOFError, ValueError, KeyError, zipfile.BadZipFile, struct.error,
            urllib.error.URLError, AttributeError):
        raise SystemExit("static qualification refused: host, archive, or scratch failure") from None
