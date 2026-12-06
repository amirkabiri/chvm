#!/usr/bin/env python3
"""Build the checkout-free consumer ZIP from committed fixture assets."""
import argparse
import json
import stat
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile, ZipInfo

SOURCE = Path(__file__).resolve().parent
REPO = SOURCE.parents[1]
ROOT = "chvm-desktop-example/"
ROWS = {1048383: "108.0.5306.0", 1465706: "138.0.7204.185"}


def manifest_bytes(platform):
    catalog = json.loads((REPO / "public" / "manifest" / (platform + ".json")).read_text(encoding="utf-8"))
    reduced = []
    for revision, version in ROWS.items():
        matches = [
            row for row in catalog
            if row.get("chromium_main_branch_position") == revision and row.get("version") == version
        ]
        if len(matches) != 1:
            raise ValueError(f"{platform}: expected one committed {revision} / {version} row")
        reduced.append({"version": version, "chromium_main_branch_position": revision})
    return (json.dumps(reduced, separators=(",", ":")) + "\n").encode("utf-8")


def text_bytes(path):
    # Match the repository's LF text even with Windows checkout conversion.
    return path.read_bytes().replace(b"\r\n", b"\n")


def build(output):
    assets = {
        name: text_bytes(SOURCE / name)
        for name in ("README.md", "package.json", "package-lock.json", "run.mjs")
    }
    for name in ("scripts/check-native-chromium.mjs", "scripts/fixtures/native-color-mix.mjs"):
        assets[name] = text_bytes(REPO / name)
    for platform in ("mac_arm", "win_x64"):
        assets["public/manifest/" + platform + ".json"] = manifest_bytes(platform)

    with ZipFile(output, "w", compression=ZIP_STORED) as archive:
        for name, content in sorted(assets.items()):
            entry = ZipInfo(ROOT + name, date_time=(1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = (stat.S_IFREG | 0o644) << 16
            archive.writestr(entry, content)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    build(parser.parse_args().output)
