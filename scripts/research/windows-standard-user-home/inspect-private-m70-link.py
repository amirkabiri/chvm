"""Read static PE metadata from one newly linked, runner-only helper."""
from hashlib import sha256
from pathlib import Path
import struct
import sys
import xml.etree.ElementTree as ET

MEMBER = "package/dist/chvm-storage-win32-x64.exe"


def verify(condition, reason):
    if not condition:
        raise ValueError(reason)


def verify_image(data):
    def read(fmt, start):
        return struct.unpack_from("<" + fmt, data, start)

    verify(256 <= len(data) <= 4 * 1024 * 1024 and data[:2] == b"MZ", "Invalid PE bounds")
    pe, = read("I", 0x3C)
    verify(0x40 <= pe <= len(data) - 24 and data[pe:pe + 4] == b"PE\0\0", "Missing PE header")
    machine, sections = read("HH", pe + 4)
    opt_size, characteristics = read("HH", pe + 20)
    opt = pe + 24
    verify(machine == 0x8664 and (characteristics & 0x2002) == 2, "Not an AMD64 executable")
    verify(200 <= opt_size and opt + opt_size + sections * 40 <= len(data) and 1 <= sections <= 32,
           "Unbounded PE header")
    magic, = read("H", opt)
    dll_flags, = read("H", opt + 70)
    entrypoint, = read("I", opt + 16)
    verify(magic == 0x20B and entrypoint != 0, "Invalid PE32+ entry point")
    verify((dll_flags & 0x4140) == 0x4140, "Missing ASLR, NX or executable CFG flag")
    count, = read("I", opt + 108)
    verify(count > 10, "Missing load configuration")
    verify(read("II", opt + 112 + 4 * 8) == (0, 0), "Unexpected certificate table")
    rva, config_len = read("II", opt + 112 + 10 * 8)
    verify(rva != 0 and config_len >= 0x94, "Truncated load configuration")

    # The IMAGE_LOAD_CONFIG_DIRECTORY64 must reside in exactly one
    # file-backed section. Inspect only its documented fixed AMD64 fields.
    possible = []
    for i in range(sections):
        _, start_rva, raw_len, start_file = read("IIII", opt + opt_size + 40 * i + 8)
        offset = rva - start_rva
        if 0 <= offset <= raw_len - 0x94 and start_file + offset <= len(data) - 0x94:
            possible.append(start_file + offset)
    verify(len(possible) == 1, "Load config is not in one bounded file-backed section")
    pos = possible[0]
    measured_len, = read("I", pos)
    dependent, = read("H", pos + 0x4E)
    guard, = read("I", pos + 0x90)
    table, entries = read("QQ", pos + 0x80)
    verify(measured_len >= 0x94 and dependent == 0x800, "Missing System32-only dependent load flag")
    verify((guard & 0x500) == 0x500 and table != 0 and entries != 0,
           "Missing CFG instrumentation or function ID table")
    return dll_flags, guard


def verify_manifest(path):
    root = ET.parse(path).getroot()
    levels = root.findall(".//{urn:schemas-microsoft-com:asm.v3}requestedExecutionLevel")
    verify(len(levels) == 1 and levels[0].attrib == {"level": "asInvoker", "uiAccess": "false"},
           "Unexpected embedded execution level or UI access")


def main(slot):
    image = slot / "chvm-storage-win32-x64.exe"
    data = image.read_bytes()
    dll_flags, guard = verify_image(data)
    verify_manifest(slot / "m70-embedded.manifest")
    print(f"M70_PRIVATE_LINK: sha256={sha256(data).hexdigest()} logical_members=[{MEMBER}] "
          f"machine=AMD64 dll_characteristics=0x{dll_flags:04x} guard_flags=0x{guard:08x} "
          "dependent_load=0x0800 asInvoker uiAccess=false unsigned non_distributable")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
