"""Inspect one historical Linux ELF without invoking its dynamic loader or browser."""

import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import tempfile
import urllib.request
import zipfile
from pathlib import Path

REVISION = "882387"
GENERATION = "1620867776197269"
ARCHIVE_SIZE = 145327010
ARCHIVE_SHA256 = "b713c7c06b9048f83ea981468fe161fcfa2f03302d4b5fe102984cde39b47a10"
MEMBER = "chrome-linux/chrome"
MEMBER_SIZE_LIMIT = 400_000_000
URL = (
    "https://storage.googleapis.com/download/storage/v1/b/chromium-browser-snapshots/o/"
    f"Linux_x64%2F{REVISION}%2Fchrome-linux.zip?alt=media&generation={GENERATION}"
)


def run(*args):
    return subprocess.run(args, check=True, capture_output=True, text=True, timeout=20).stdout


def download(path):
    digest = hashlib.sha256()
    count = 0
    request = urllib.request.Request(URL, headers={"Accept-Encoding": "identity"})
    with urllib.request.urlopen(request, timeout=25) as response, path.open("xb") as out:
        if (
            response.geturl() != URL
            or response.status != 200
            or response.headers.get("x-goog-generation") != GENERATION
            or response.headers.get("content-encoding", "identity") != "identity"
        ):
            raise ValueError("inexact archive response")
        while chunk := response.read(1024 * 1024):
            count += len(chunk)
            if count > ARCHIVE_SIZE:
                raise ValueError("oversized archive")
            digest.update(chunk)
            out.write(chunk)
    if count != ARCHIVE_SIZE or digest.hexdigest() != ARCHIVE_SHA256:
        raise ValueError("archive length or digest mismatch")


def read_version_sections(output, kind):
    match = re.search(
        rf"(?ms)^Version {kind} section.*?(?=^Version \w+ section|\Z)", output
    )
    if not match:
        return {}
    names = {}
    provider = None
    for line in match[0].splitlines():
        if entry := re.search(r"\bFile: (\S+)", line):
            provider = entry[1]
        if label := re.search(r"\bName: (\S+)", line):
            names.setdefault(provider, set()).add(label[1])
    return names


def metadata(path, readelf):
    header = run(readelf, "-hW", str(path))
    if not re.search(r"Class:\s+ELF64\b", header) or not re.search(
        r"Machine:\s+Advanced Micro Devices X86-64\b", header
    ):
        raise ValueError("not ELF64 x86-64")
    headers = run(readelf, "-lW", str(path))
    interp = re.search(r"\[Requesting program interpreter: (/[^]\s]+)\]", headers)
    dynamic = run(readelf, "-dW", str(path))
    needed = sorted(set(re.findall(r"\(NEEDED\).*?\[([^]\s]+)\]", dynamic)))
    required_versions = read_version_sections(run(readelf, "-VW", str(path)), "needs")
    if not interp or not needed or not required_versions or None in required_versions:
        raise ValueError("missing interpreter, direct dependencies, or required versions")
    if set(required_versions) - set(needed):
        raise ValueError("version requirements are not attached to direct dependencies")
    return interp[1], needed, required_versions, bool(re.search(r"\((?:RPATH|RUNPATH)\)", dynamic))


def stock_cache(ldconfig):
    paths = {}
    for line in run(ldconfig, "-p").splitlines():
        row = re.fullmatch(r"\s*(\S+) \(([^)]+)\) => (/\S+)", line)
        if row and "x86-64" in row[2].split(","):
            paths.setdefault(row[1], Path(row[3]))
    if "libc.so.6" not in paths:
        raise ValueError("stock x86-64 library cache could not be parsed")
    return paths


def compare(needed, required_versions, providers, readelf):
    missing = [name for name in needed if name not in providers or not providers[name].is_file()]
    missing_versions = {}
    for name, required in sorted(required_versions.items()):
        if name in missing:
            continue
        definitions = read_version_sections(run(readelf, "-VW", str(providers[name])), "definition")
        absent = sorted(required - definitions.get(None, set()))
        if absent:
            missing_versions[name] = absent
    return missing, missing_versions


def main():
    if platform.freedesktop_os_release().get("VERSION_ID") != "24.04":
        raise ValueError("expected stock Ubuntu 24.04")
    if platform.machine() != "x86_64" or os.geteuid() == 0:
        raise ValueError("expected a stock non-root x86-64 runner")
    if os.environ.get("LD_LIBRARY_PATH") or os.environ.get("LD_PRELOAD"):
        raise ValueError("expected no process-wide loader overrides")
    os.umask(0o077)
    readelf, ldconfig = shutil.which("readelf"), shutil.which("ldconfig")
    if not readelf or not ldconfig:
        raise ValueError("required stock inspection tools are missing")
    providers = stock_cache(ldconfig)
    missing, versions = compare(
        ["libc.so.6", "libchvm-static-control.so.0"],
        {"libc.so.6": {"CHVM_STATIC_MISSING_VERSION_1"}},
        providers,
        readelf,
    )
    if missing != ["libchvm-static-control.so.0"] or versions != {
        "libc.so.6": ["CHVM_STATIC_MISSING_VERSION_1"]
    }:
        raise ValueError("static observer did not detect missing-library/version controls")
    with tempfile.TemporaryDirectory(prefix="chvm-m92-static-") as temp:
        archive = Path(temp) / "archive.zip"
        member = Path(temp) / "non-executable-elf-data"
        download(archive)
        with zipfile.ZipFile(archive) as source:
            matched = [info for info in source.infolist() if info.filename == MEMBER]
            if len(matched) != 1 or not 0 < matched[0].file_size <= MEMBER_SIZE_LIMIT:
                raise ValueError("wrong executable member")
            member_size = matched[0].file_size
            with source.open(matched[0]) as stream, member.open("xb") as out:
                shutil.copyfileobj(stream, out, 1024 * 1024)
        if member.stat().st_size != member_size or member.stat().st_mode & 0o111:
            raise ValueError("short member or unsafe permissions")
        interp, needed, required, search_path = metadata(member, readelf)
        result = compare(needed, required, providers, readelf)
    interpreter_exists = interp == "/lib64/ld-linux-x86-64.so.2" and Path(interp).is_file()
    print(json.dumps({
        "os": platform.freedesktop_os_release().get("VERSION_ID"),
        "image": os.environ.get("ImageVersion"),
        "revision": REVISION,
        "archive_sha256": ARCHIVE_SHA256,
        "inspected_member_bytes": member_size,
        "interpreter": interp,
        "interpreter_exists": interpreter_exists,
        "direct_sonames": needed,
        "version_count": sum(len(group) for group in required.values()),
        "missing_sonames": result[0],
        "missing_versions": result[1],
        "archive_defines_loader_search_path": search_path,
        "browser_executed": False,
        "scope": "stock cache names and version definitions only",
    }, sort_keys=True))
    if not interpreter_exists or search_path or any(result):
        raise ValueError("static ELF preflight failed: see reported interpreter and dependencies")


if __name__ == "__main__":
    main()
