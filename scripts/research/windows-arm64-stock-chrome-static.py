#!/usr/bin/env python3
"""Read only fixed stock Chrome files on one Windows ARM64 runner image."""
import ctypes
import io
import os
from pathlib import Path
import stat
import struct
import sys

IMAGE = "20261207.238.1"
FILE_VERSION = (158, 0, 8127, 108)
VERSION_DIR = "158.0.8127.108"
MACHINE_ARM64 = 0xAA64
PE32_PLUS = 0x20B
EXE_CAP = 16 << 20
APP_PATH = r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe"
EXPECTED_EXE = r"C:\Program Files\Google\Chrome\Application\chrome.exe"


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


def matches_registration(value):
    return isinstance(value, str) and value.casefold() == EXPECTED_EXE.casefold()


def machine_chrome():
    import winreg
    with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, APP_PATH, 0,
                        winreg.KEY_READ | winreg.KEY_WOW64_64KEY) as key:
        value, value_type = winreg.QueryValueEx(key, "")
    need(value_type == winreg.REG_SZ and matches_registration(value), "machine-path-not-exact")
    return Path(EXPECTED_EXE)


def plain_file_info(path):
    for directory in path.parents:
        item = directory.lstat()
        need(stat.S_ISDIR(item.st_mode) and not
             (item.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT), "install-parent-refused")
    item = path.lstat()
    need(stat.S_ISREG(item.st_mode) and not
         (item.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT), "install-file-refused")
    return item


def file_identity(item):
    return item.st_dev, item.st_ino, item.st_size, item.st_mtime_ns


def inspect_core(path, with_version=False):
    first = plain_file_info(path)
    need(first.st_ino > 0, "install-file-identity")
    expected = file_identity(first)
    with path.open("rb") as stream:
        need(file_identity(os.fstat(stream.fileno())) == expected, "install-open-identity")
        if with_version:
            need(64 <= first.st_size <= EXE_CAP, "version-exe-bound")
            version_from_exe(exact_read(stream, first.st_size, 0, first.st_size))
        else:
            pe_headers(stream, first.st_size)  # PE header only; do not read DLL bodies.
        need(file_identity(os.fstat(stream.fileno())) == expected, "install-read-identity")
    return expected


def qualify():
    native_interpreter()
    need(os.environ.get("ImageVersion") == IMAGE, "stock-image-pin")
    self_test()
    executable = machine_chrome()
    versioned = executable.parent / VERSION_DIR
    core = (executable, versioned / "chrome.dll", versioned / "chrome_elf.dll")
    seen = [inspect_core(path, i == 0) for i, path in enumerate(core)]
    need(all(file_identity(plain_file_info(path)) == identity for path, identity in zip(core, seen))
         and machine_chrome() == executable, "install-changed-during-observation")
    print("image=20261207.238.1; Windows/Python ARM64; stock Chrome 158.0.8127.108;"
          " three ARM64 PE32+ headers; static launch prerequisites only.")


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
    struct.pack_into("<IIII", exe, at + 40, 0xFEEF04BD, 0x00010000, FILE_VERSION[0] << 16 | FILE_VERSION[1],
                     FILE_VERSION[2] << 16 | FILE_VERSION[3])
    return exe


def self_test():
    exe = synthetic_pe()
    need(version_from_exe(exe) == FILE_VERSION, "synthetic-positive")
    for fmt, offset, value in (("<H", 132, 0x8664), ("<H", 152, 0x10B),
                               ("<I", 152 + 128, 0), ("<I", 512 + 96, 0xFFFFFFFF),
                               ("<I", 512 + 128 + 40, 0), ("<I", 512 + 128 + 52, (FILE_VERSION[2] + 1) << 16)):
        wrong = bytearray(exe)
        struct.pack_into(fmt, wrong, offset, value)
        try:
            version_from_exe(wrong)
        except Refused:
            pass
        else:
            raise Refused("synthetic-negative-admitted")
    need(matches_registration(EXPECTED_EXE) and matches_registration(EXPECTED_EXE.lower()),
         "synthetic-exact-path")
    for path in (r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
                 r"C:\Users\fixture\AppData\Local\Google\Chrome\Application\chrome.exe",
                 r"\\?\C:\Program Files\Google\Chrome\Application\chrome.exe",
                 EXPECTED_EXE + " --test", '"' + EXPECTED_EXE + '"'):
        need(not matches_registration(path), "synthetic-nonexact-path")
    print("Inert PE resource and registration controls passed.")


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["--self-test"]:
            self_test()
        elif not sys.argv[1:]:
            qualify()
        else:
            raise Refused("fixture-mode")
    except Refused as exc:
        raise SystemExit("stock Chrome static predecessor refused: " + str(exc)) from None
    except (OSError, EOFError, ValueError, KeyError, struct.error, AttributeError):
        raise SystemExit("stock Chrome static predecessor refused: host, registry, or file failure") from None
