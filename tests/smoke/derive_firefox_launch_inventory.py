"""Derive a review inventory from one exact Firefox archive; Python 3.11+."""

import argparse
import hashlib
import io
import json
import re
import tarfile

size = 85_495_448
digest = "59d3245692ab4522bac50a8fe06d55e5783f95fe0bae9416bc93b113d3d8bc99"
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("archive", help="local Firefox ESR 153.9.0 archive")
args = parser.parse_args()
with open(args.archive, "rb") as archive:
    compressed = archive.read(size + 1)
    if len(compressed) != size or hashlib.sha256(compressed).hexdigest() != digest:
        parser.exit(1, "archive did not match the exact Mozilla pin\n")
# Parse only the already verified bytes; extract no files and start no browser.
entries = {}
total = 0
with tarfile.open(fileobj=io.BytesIO(compressed), mode="r|xz") as tar:
    for item in tar:
        parts = item.name.split("/")
        if (not item.isreg() or not 2 <= len(parts) <= 8 or parts[0] != "firefox" or
                not all(re.fullmatch(r"[A-Za-z0-9._+-]+", p) and p not in (".", "..") for p in parts) or
                item.mode & 0o7022 or item.name in entries or item.size < 0 or len(entries) >= 53):
            raise ValueError("unexpected archive entry")
        total += item.size
        if total > 323_228_943:
            raise ValueError("expanded bytes exceed pin")
        with tar.extractfile(item) as member:
            entries[item.name] = {"size": item.size, "sha256": hashlib.file_digest(member, "sha256").hexdigest()}
if len(entries) != 53 or total != 323_228_943 or not {"firefox/firefox", "firefox/firefox-bin", "firefox/libxul.so"} <= entries.keys():
    raise ValueError("archive inventory does not match pin")
if any("/".join(path.split("/")[:n]) in entries for path in entries for n in range(1, len(path.split("/")))):
    raise ValueError("archive file/directory collision")
print(json.dumps({"archiveSha256": digest, "files": entries}, sort_keys=True, indent=2))
