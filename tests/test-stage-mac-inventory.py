"""Inert archive-inventory tests; do not execute anything from a ZIP."""
from io import BytesIO
from pathlib import Path
import plistlib
import runpy
import stat
import struct
import unittest
from zipfile import ZipFile

m = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/stage-mac-arm-historical-archive.py"))
pin = m["ARM92"]
main = m["MAIN"]
info = m["CONTENTS"] + "/Info.plist"

class Cases(unittest.TestCase):
    def identity(self, cpu, executable, version):
        content = {
            info: plistlib.dumps({"CFBundleExecutable": executable, "CFBundleShortVersionString": version}),
            main: struct.pack("<II", 0xFEEDFACF, cpu),
            pin.framework: struct.pack("<II", 0xFEEDFACF, 0x0100000C),
        }
        data = BytesIO()
        with ZipFile(data, "w") as out:
            for name, body in content.items():
                out.writestr(name, body)
        with ZipFile(data) as archive:
            index = {e.filename: (e, stat.S_IFREG, 0o755) for e in archive.infolist()}
            m["verify_inventory_identity"](archive, index, pin)

    def test_exact_bundle_identity(self):
        self.identity(0x0100000C, "Chromium", pin.version)

    def test_unexpected_executable_version_and_cpu(self):
        for cpu, executable, version, message in [
            (0x01000007, "Chromium", pin.version, "thin arm64"),
            (0x0100000C, "Other", pin.version, "bundle metadata"),
            (0x0100000C, "Chromium", "93.0.0.0", "bundle metadata"),
        ]:
            with self.subTest(cpu=cpu, executable=executable, version=version):
                with self.assertRaisesRegex(ValueError, message):
                    self.identity(cpu, executable, version)

    def test_link_chains_resolve_and_cycles_fail(self):
        root = m["APP"]
        a, b, c = (root + "/" + suffix for suffix in ("A", "B", "C"))
        index = {a: (None, stat.S_IFLNK, 0), b: (None, stat.S_IFLNK, 0), c: (None, stat.S_IFREG, 0)}
        m["verify_link_graph"](index, {a: "B", b: "C"})
        with self.assertRaisesRegex(ValueError, "chain"):
            m["verify_link_graph"](index, {a: "B", b: "A"})
        with self.assertRaisesRegex(ValueError, "absent"):
            m["verify_link_graph"](index, {a: "absent", b: "C"})
        with self.assertRaisesRegex(ValueError, "Noncanonical"):
            m["verify_link_graph"](index, {a: "../outside", b: "C"})

if __name__ == "__main__":
    unittest.main()
