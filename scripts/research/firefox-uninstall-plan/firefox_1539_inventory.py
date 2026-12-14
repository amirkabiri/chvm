"""Read the exact reviewed Firefox archive from stdin; never extract or open Firefox."""
import hashlib
import json
import lzma
from pathlib import Path
import re
import sys

ARCHIVE_URL = (
    "https://archive.mozilla.org/pub/firefox/releases/153.9.0esr/"
    "linux-x86_64/en-US/firefox-153.9.0esr.tar.xz"
)
ARCHIVE_BYTES = 85_495_448
ARCHIVE_SHA256 = "59d3245692ab4522bac50a8fe06d55e5783f95fe0bae9416bc93b113d3d8bc99"
ARCHIVE_FILES = 53
EXPANDED_BYTES = 323_228_943
ARCHIVE_INVENTORY_SHA256 = "6dc2e9944d78405d91edefb8f51ba742ade8796b474a9dad6b4cd75155d618fe"
WRAPPER_INVENTORY_SHA256 = "e719268be2f5e817e7f59dcc16e97aa6efe9e7ad87f09387c19e6634c7d868e1"
RECEIPT_SHA256 = "03ffb43109733542ada86dcb6b77e8c96416231469b73c4e21b7e9c7f5c067fd"
RECEIPT_NAME = "verified-artifact.json"
WRAPPER_ROWS = 66
MAX_REVIEWED_BYTES = 16 * 1024
REVIEWED_NAME = "firefox-153.9.0esr-linux64-en-US.inventory.jsonl"
BLOCK = 512
CHUNK = 1024 * 1024
XZ_MEMORY = 128 * 1024 * 1024
PATH = re.compile(rb"firefox/[A-Za-z0-9_.+/-]+")
PAX_MTIME = re.compile(rb"([1-9][0-9]*) mtime=[0-9]+(?:\.[0-9]+)?\n")


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def compact(value):
    return json.dumps(value, separators=(",", ":")).encode("utf-8")


def sha256(value):
    return hashlib.sha256(value).hexdigest()


def exact(stream, count):
    data = stream.read(count)
    require(len(data) == count, "Truncated archive")
    return data


def octal(data):
    match = re.fullmatch(rb" *([0-7]+)[\0 ]*", data)
    require(match, "Invalid tar numeric field")
    return int(match[1], 8)


def padding(stream, size):
    require(not any(exact(stream, -size % BLOCK)), "Nonzero member padding")


class XzReader:
    """A bounded reader for one XZ stream, without concatenation or trailing data."""

    def __init__(self, data):
        self.data = data
        self.offset = 0
        self.decoder = lzma.LZMADecompressor(format=lzma.FORMAT_XZ, memlimit=XZ_MEMORY)

    def read(self, count):
        result = bytearray()
        while len(result) < count and not self.decoder.eof:
            incoming = b""
            if self.decoder.needs_input:
                incoming = self.data[self.offset:self.offset + CHUNK]
                require(incoming, "Truncated XZ stream")
                self.offset += len(incoming)
            result.extend(self.decoder.decompress(incoming, max_length=count - len(result)))
        if self.decoder.eof:
            require(not self.decoder.unused_data and self.offset == len(self.data),
                    "Unexpected trailing or concatenated XZ data")
        return bytes(result)


def firefox_path(name):
    return (PATH.fullmatch(name)
            and all(part not in (b"", b".", b"..") for part in name.split(b"/")))


def read_paths(data, file_limit, byte_limit):
    """Inspect raw tar records from exact, already authenticated, or inert fixture bytes."""
    files = {}
    total = 0
    pending_mtime = False
    stream = XzReader(data)
    while True:
        header = exact(stream, BLOCK)
        if not any(header):
            tail = stream.read(64 * 1024 + 1)
            require(not pending_mtime and BLOCK <= len(tail) <= 64 * 1024
                    and len(tail) % BLOCK == 0 and not any(tail), "Invalid end of archive")
            break
        require(header[257:265] in (b"ustar  \0", b"ustar\x0000"), "Unknown tar header")
        require(not any(header[345:500]) and not any(header[157:257]),
                "Unexpected tar link target or path prefix")
        require(octal(header[148:156]) == sum(header[:148]) + 8 * 32 + sum(header[156:]),
                "Wrong tar header checksum")
        mode = octal(header[100:108])
        size = octal(header[124:136])
        kind = header[156:157]
        require((mode & 0o7022) == 0, "Unexpected tar permission mode")
        if kind == b"x":
            require(not pending_mtime and len(files) < file_limit and 0 < size <= 128,
                    "Unexpected PAX record count or length")
            value = exact(stream, size)
            match = PAX_MTIME.fullmatch(value)
            require(match and int(match[1]) == size, "Only a local PAX mtime is allowed")
            padding(stream, size)
            pending_mtime = True
            continue
        require(kind in (b"0", b"\0"), "Only regular archive members are allowed")
        require(pending_mtime, "Missing local PAX mtime")
        pending_mtime = False
        name, nul, remainder = header[:100].partition(b"\0")
        require(nul and not any(remainder) and firefox_path(name), "Unexpected archive member name")
        path = name.decode("ascii")
        total += size
        require(path not in files and len(files) < file_limit and total <= byte_limit,
                "Duplicate or oversized inventory")
        digest = hashlib.sha256()
        for offset in range(0, size, CHUNK):
            digest.update(exact(stream, min(CHUNK, size - offset)))
        padding(stream, size)
        files[path] = {"type": "file", "size": size, "sha256": digest.hexdigest()}
    require(len(files) == file_limit and total == byte_limit, "Unexpected inventory totals")
    directories = set()
    for path in files:
        parts = path.split("/")
        for end in range(1, len(parts)):
            parent = "/".join(parts[:end])
            require(parent not in files, "An archive file is also a directory parent")
            directories.add(parent)
    return files | {path: {"type": "directory"} for path in directories}


def json_lines(inventory):
    return b"".join(compact({"path": path, **inventory[path]}) + b"\n" for path in sorted(inventory))


def receipt_bytes():
    return compact({
        "schemaVersion": 1, "provider": "firefox-mozilla", "version": "153.9.0esr",
        "buildId": "20261202012535", "platform": "linux64", "locale": "en-US",
        "sha256": ARCHIVE_SHA256,
    })


def reviewed_header():
    receipt = json.loads(receipt_bytes())
    return compact({
        "schemaVersion": 1, "provider": receipt["provider"], "version": receipt["version"],
        "platform": receipt["platform"], "locale": receipt["locale"],
        "archive": {"url": ARCHIVE_URL, "size": ARCHIVE_BYTES, "sha256": ARCHIVE_SHA256,
                    "inventorySha256": ARCHIVE_INVENTORY_SHA256},
        "receipt": {"path": RECEIPT_NAME, "size": len(receipt_bytes()), "sha256": RECEIPT_SHA256},
        "inventory": {"rows": WRAPPER_ROWS, "sha256": WRAPPER_INVENTORY_SHA256},
    })


def parse_reviewed_rows(data):
    """Read the closed JSONL schema; the caller must check trusted digests first."""
    lines = data.split(b"\n")
    require(len(lines) == WRAPPER_ROWS + 1 and not lines[-1], "Wrong reviewed inventory row count")
    rows = {}
    previous = ""
    for line in lines[:-1]:
        row = json.loads(line)
        require(type(row) is dict, "Wrong reviewed inventory row type")
        path, kind = row.get("path"), row.get("type")
        require(type(path) is str and path.isascii() and previous < path
                and (path in ("firefox", RECEIPT_NAME) or firefox_path(path.encode("ascii"))),
                "Invalid, unsorted or duplicate reviewed inventory path")
        previous = path
        if kind == "directory":
            require(path != RECEIPT_NAME and tuple(row) == ("path", "type"), "Wrong reviewed directory row")
        else:
            require(kind == "file" and path != "firefox" and tuple(row) == ("path", "type", "size", "sha256")
                    and type(row["size"]) is int and 0 <= row["size"] <= EXPANDED_BYTES
                    and type(row["sha256"]) is str and re.fullmatch(r"[0-9a-f]{64}", row["sha256"]),
                    "Wrong reviewed file row")
        require(compact(row) == line, "Noncanonical reviewed inventory row")
        rows[path] = {key: value for key, value in row.items() if key != "path"}
    require(rows.get(RECEIPT_NAME) == {"type": "file", "size": 212, "sha256": RECEIPT_SHA256},
            "Wrong reviewed receipt row")
    archive = {path: row for path, row in rows.items() if path != RECEIPT_NAME}
    files = {path: row["size"] for path, row in archive.items() if row["type"] == "file"}
    directories = {path for path, row in archive.items() if row["type"] == "directory"}
    require(len(files) == ARCHIVE_FILES and sum(files.values()) == EXPANDED_BYTES
            and len(directories) == 12, "Wrong reviewed archive totals")
    parents = {"/".join(path.split("/")[:end]) for path in files for end in range(1, len(path.split("/")))}
    require(directories == parents, "Wrong reviewed directory parent set")
    return rows


def admit_reviewed_inventory(data):
    require(len(data) <= MAX_REVIEWED_BYTES, "Oversized reviewed inventory")
    header, newline, body = data.partition(b"\n")
    require(newline and header == reviewed_header(), "Reviewed inventory metadata mismatch")
    require(sha256(body) == WRAPPER_INVENTORY_SHA256, "Reviewed wrapper inventory SHA-256 mismatch")
    rows = parse_reviewed_rows(body)
    archive = {path: row for path, row in rows.items() if path != RECEIPT_NAME}
    require(sha256(json_lines(archive)) == ARCHIVE_INVENTORY_SHA256, "Reviewed archive inventory SHA-256 mismatch")
    return rows


def read_reviewed_inventory():
    with Path(__file__).with_name(REVIEWED_NAME).open("rb") as source:
        return admit_reviewed_inventory(source.read(MAX_REVIEWED_BYTES + 1))


def verified_wrapper(data):
    require(len(data) == ARCHIVE_BYTES, "Wrong exact archive length")
    require(sha256(data) == ARCHIVE_SHA256, "Wrong exact archive SHA-256")
    rows = read_paths(data, ARCHIVE_FILES, EXPANDED_BYTES)
    require(len(rows) == 65 and sha256(json_lines(rows)) == ARCHIVE_INVENTORY_SHA256,
            "Archive inventory did not match the reviewed digest")
    receipt = receipt_bytes()
    require(len(receipt) == 212 and sha256(receipt) == RECEIPT_SHA256, "Generated receipt drift")
    rows[RECEIPT_NAME] = {"type": "file", "size": len(receipt), "sha256": RECEIPT_SHA256}
    result = json_lines(rows)
    require(len(rows) == WRAPPER_ROWS and sha256(result) == WRAPPER_INVENTORY_SHA256,
            "Wrapper inventory did not match the reviewed digest")
    return result


def main():
    versioned = sys.argv[1:] == ["--versioned"]
    if sys.argv[1:] and not versioned:
        print("Usage: python3 -I firefox_1539_inventory.py [--versioned] < exact-firefox-archive.tar.xz",
              file=sys.stderr)
        return 2
    try:
        result = verified_wrapper(sys.stdin.buffer.read(ARCHIVE_BYTES + 1))
        if versioned:
            result = reviewed_header() + b"\n" + result
            admit_reviewed_inventory(result)
    except (ValueError, OSError, EOFError, lzma.LZMAError) as error:
        print(f"Firefox inventory refused: {error}", file=sys.stderr)
        return 1
    sys.stdout.buffer.write(result)
    return 0


if __name__ == "__main__":
    sys.exit(main())
