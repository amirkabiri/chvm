"""Inert input controls for the exact Firefox archive inventory reader."""
import hashlib
import io
import json
import lzma
from pathlib import Path
import runpy
import subprocess
import sys
import tarfile
import unittest

SCRIPT = Path(__file__).with_name("firefox_1539_inventory.py")
GENERATOR = runpy.run_path(str(SCRIPT))
INVOCATION = [sys.executable, "-I", str(SCRIPT)]
read_paths = GENERATOR["read_paths"]
json_lines = GENERATOR["json_lines"]
REVIEWED_PATH = SCRIPT.with_name(GENERATOR["REVIEWED_NAME"])


def raw_fixture(*entries):
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w", format=tarfile.PAX_FORMAT) as archive:
        for name, payload, overrides in entries:
            record = tarfile.TarInfo(name)
            record.size = len(payload)
            record.pax_headers = {"mtime": "1796180650.0"}
            for field, value in overrides.items():
                setattr(record, field, value)
            archive.addfile(record, io.BytesIO(payload))
    return buffer.getvalue()


class InventoryTests(unittest.TestCase):
    def inspect(self, raw, count, size):
        return read_paths(lzma.compress(raw), count, size)

    def test_canonical_rows_sort_ascii_and_infer_directories(self):
        raw = raw_fixture(("firefox/B/z", b"z", {}), ("firefox/A", b"a", {}))
        rows = self.inspect(raw, 2, 2)
        a = hashlib.sha256(b"a").hexdigest().encode("ascii")
        z = hashlib.sha256(b"z").hexdigest().encode("ascii")
        self.assertEqual(json_lines(rows),
                         b'{"path":"firefox","type":"directory"}\n'
                         b'{"path":"firefox/A","type":"file","size":1,"sha256":"' + a + b'"}\n'
                         b'{"path":"firefox/B","type":"directory"}\n'
                         b'{"path":"firefox/B/z","type":"file","size":1,"sha256":"' + z + b'"}\n')

    def test_refuses_pax_overrides_and_missing_metadata(self):
        for headers, message in [
            ({"mtime": "1796180650.0", "path": "firefox/another"}, "Only a local PAX mtime"),
            ({"mtime": "1796180650.0", "size": "1"}, "Only a local PAX mtime"),
            ({"atime": "1796180650.0"}, "Only a local PAX mtime"),
            ({}, "Missing local PAX mtime"),
        ]:
            with self.subTest(headers=headers), self.assertRaisesRegex(ValueError, message):
                self.inspect(raw_fixture(("firefox/file", b"x", {"pax_headers": headers})), 1, 1)

    def test_refuses_nonregular_modes_and_names(self):
        cases = [
            ("firefox/dir", {"type": tarfile.DIRTYPE}, "Only regular"),
            ("firefox/link", {"type": tarfile.LNKTYPE, "linkname": "firefox/another"}, "Unexpected tar link"),
            ("firefox/link", {"type": tarfile.SYMTYPE, "linkname": "firefox/another"}, "Unexpected tar link"),
            ("firefox/file", {"mode": 0o666}, "Unexpected tar permission mode"),
            ("another/file", {}, "Unexpected archive member name"),
            ("firefox/../outside", {}, "Unexpected archive member name"),
            ("/firefox/file", {}, "Unexpected archive member name"),
        ]
        for name, overrides, message in cases:
            with self.subTest(name=name, overrides=overrides), self.assertRaisesRegex(ValueError, message):
                self.inspect(raw_fixture((name, b"", overrides)), 1, 1)

    def test_refuses_duplicate_extra_oversized_and_colliding_members(self):
        x = ("firefox/file", b"x", {})
        y = ("firefox/another", b"y", {})
        z = ("firefox/file/child", b"z", {})
        cases = [
            ((x, x), 2, 2, "Duplicate or oversized"),
            ((x, y), 1, 2, "Unexpected PAX record count"),
            ((x, y), 2, 1, "Duplicate or oversized"),
            ((x, z), 2, 2, "also a directory parent"),
        ]
        for members, count, size, message in cases:
            with self.subTest(members=members, count=count, size=size), self.assertRaisesRegex(ValueError, message):
                self.inspect(raw_fixture(*members), count, size)

    def test_refuses_bad_checksums_padding_and_trailing_records(self):
        raw = raw_fixture(("firefox/file", b"x", {}))
        for offset, message in [
            (2 * 512 + 148, "Wrong tar header checksum"),
            (3 * 512 + 1, "Nonzero member padding"),
            (len(raw) - 1, "Invalid end of archive"),
        ]:
            changed = bytearray(raw)
            changed[offset] = ord("1" if changed[offset] != ord("1") else "2")
            with self.subTest(offset=offset), self.assertRaisesRegex(ValueError, message):
                self.inspect(bytes(changed), 1, 1)
        with self.assertRaisesRegex(ValueError, "Unexpected trailing or concatenated XZ data"):
            read_paths(lzma.compress(raw) + lzma.compress(b"inert"), 1, 1)
        with self.assertRaisesRegex(ValueError, "Truncated XZ stream"):
            read_paths(lzma.compress(raw)[:-8], 1, 1)

    def test_versioned_data_binds_the_exact_metadata_and_rows(self):
        data = REVIEWED_PATH.read_bytes()
        header, rows = data.split(b"\n", 1)
        admitted = GENERATOR["read_reviewed_inventory"]()
        self.assertEqual(GENERATOR["reviewed_header"](), header)
        self.assertEqual(json_lines(admitted), rows)
        self.assertEqual(len(admitted), 66)
        self.assertEqual(admitted["verified-artifact.json"], {
            "type": "file", "size": 212, "sha256": hashlib.sha256(GENERATOR["receipt_bytes"]()).hexdigest(),
        })
        self.assertEqual(admitted["firefox/removed-files"], {
            "type": "file", "size": 0, "sha256": hashlib.sha256(b"").hexdigest(),
        })

    def test_metadata_mismatch_refuses_even_when_inventory_rows_are_unchanged(self):
        header, rows = REVIEWED_PATH.read_bytes().split(b"\n", 1)
        for path, value in [
            (("provider",), "chromium-snapshot"), (("version",), "153.8.0esr"),
            (("platform",), "linux-aarch64"), (("locale",), "en-GB"),
            (("archive", "url"), "https://example.invalid/other.tar.xz"),
            (("archive", "size"), 85_495_449), (("archive", "sha256"), "0" * 64),
            (("receipt", "path"), "other.json"), (("receipt", "sha256"), "0" * 64),
        ]:
            descriptor = json.loads(header)
            target = descriptor if len(path) == 1 else descriptor[path[0]]
            target[path[-1]] = value
            data = GENERATOR["compact"](descriptor) + b"\n" + rows
            with self.subTest(path=path), self.assertRaisesRegex(ValueError, "metadata mismatch"):
                GENERATOR["admit_reviewed_inventory"](data)

    def test_well_formed_altered_rows_cannot_authorize_themselves_with_a_new_digest(self):
        header, rows = REVIEWED_PATH.read_bytes().split(b"\n", 1)
        candidate = GENERATOR["parse_reviewed_rows"](rows)
        candidate["firefox/application.ini"]["sha256"] = "0" * 64
        altered = json_lines(candidate)
        self.assertEqual(len(GENERATOR["parse_reviewed_rows"](altered)), 66)
        with self.assertRaisesRegex(ValueError, "wrapper inventory SHA-256 mismatch"):
            GENERATOR["admit_reviewed_inventory"](header + b"\n" + altered)
        descriptor = json.loads(header)
        descriptor["inventory"]["sha256"] = hashlib.sha256(altered).hexdigest()
        del candidate["verified-artifact.json"]
        descriptor["archive"]["inventorySha256"] = hashlib.sha256(json_lines(candidate)).hexdigest()
        with self.assertRaisesRegex(ValueError, "metadata mismatch"):
            GENERATOR["admit_reviewed_inventory"](GENERATOR["compact"](descriptor) + b"\n" + altered)

    def test_closed_schema_rejects_noncanonical_and_unsorted_rows(self):
        _, rows = REVIEWED_PATH.read_bytes().split(b"\n", 1)
        candidate = GENERATOR["parse_reviewed_rows"](rows)
        candidate["firefox/application.ini"]["size"] = True
        with self.assertRaisesRegex(ValueError, "Wrong reviewed file row"):
            GENERATOR["parse_reviewed_rows"](json_lines(candidate))
        lines = rows.splitlines(keepends=True)
        with self.assertRaisesRegex(ValueError, "unsorted or duplicate"):
            GENERATOR["parse_reviewed_rows"](lines[1] + lines[0] + b"".join(lines[2:]))
        with self.assertRaisesRegex(ValueError, "Noncanonical"):
            GENERATOR["parse_reviewed_rows"](b" " + rows)

    def test_archive_identity_gate_precedes_decoding(self):
        with self.assertRaisesRegex(ValueError, "Wrong exact archive SHA-256"):
            GENERATOR["verified_wrapper"](bytes(GENERATOR["ARCHIVE_BYTES"]))

    def test_cli_refuses_unreviewed_bytes_without_emitting_any_rows(self):
        result = subprocess.run(INVOCATION, input=b"inert", capture_output=True, timeout=5)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, b"")
        self.assertIn(b"Wrong exact archive length", result.stderr)
        result = subprocess.run(INVOCATION + ["extra-argument"], input=b"", capture_output=True, timeout=5)
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, b"")
        self.assertIn(b"Usage:", result.stderr)


if __name__ == "__main__":
    unittest.main()
