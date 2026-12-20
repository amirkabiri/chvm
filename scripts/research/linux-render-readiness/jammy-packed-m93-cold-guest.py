#!/usr/bin/env python3
"""Test-only cold M93 install/lookup; never sends the open command."""
import errno
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tarfile
import tempfile

NODE = Path("/opt/chvm-verified-node-22.24.0/bin/node")
NPM = NODE.parent.parent / "lib/node_modules/npm/bin/npm-cli.js"
PACK = Path("/mnt/chvm-cold-input/chvm.tgz")
CONSUMER = Path("/var/lib/chvm-packed-cold/consumer")
HOME = Path("/mnt/chvm-packed-data/home with spaces")
PROVIDER = "chromium-linux-preview"
VERSION = "93.0.4532.0"
REVISION = "888991"
GENERATION = "1622756222334857"
ARCHIVE_SHA = "bb92dd89f02b7d9fcafadebf07994706555c96ccf9fe949572be04e4fa1ddaa2"
EXECUTABLE_SHA = "ad542ebc9ddb67c8cd1b5bf62bb1de216763835924cb19f15bb8b2cc379c5585"
RECEIPT = dict(schemaVersion=1, provider=PROVIDER, versionLabel=VERSION, revision=REVISION,
               platform="linux64", generation=GENERATION, sha256=ARCHIVE_SHA)
MEMBERS = {"package/package.json", "package/dist/cli.cjs", "package/README.md",
           "package/CHANGELOG.md", "package/LICENSE"}


def exact_package(data, digest):
    assert 1 <= len(data) <= 2_000_000 and re.fullmatch(r"[a-f0-9]{64}", digest)
    assert hashlib.sha256(data).hexdigest() == digest
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        rows = {}
        for member in archive:
            assert len(rows) < len(MEMBERS) and member.name in MEMBERS and member.name not in rows
            assert member.isfile() and 0 < member.size <= 12_000_000 and not member.mode & 0o7000
            with archive.extractfile(member) as file:
                rows[member.name] = file.read(member.size + 1)
                assert len(rows[member.name]) == member.size
        assert set(rows) == MEMBERS
    manifest = json.loads(rows["package/package.json"])
    assert manifest["name"] == "chvm" and re.fullmatch(r"\d+\.\d+\.\d+", manifest["version"])
    assert manifest["bin"] in ({"chvm": "./dist/cli.cjs"}, {"chvm": "dist/cli.cjs"})
    assert not manifest.get("dependencies") and not manifest.get("optionalDependencies")
    assert not manifest.get("bundledDependencies") and not manifest.get("bundleDependencies")
    assert not manifest.get("peerDependencies")
    return manifest["version"], hashlib.sha256(rows["package/dist/cli.cjs"]).hexdigest()


def pinned_read(path, max_bytes, uid, mode=None):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as stream:
        s = os.fstat(stream.fileno())
        assert stat.S_ISREG(s.st_mode) and s.st_uid == uid and s.st_nlink == 1 and s.st_size <= max_bytes
        if mode is not None:
            assert stat.S_IMODE(s.st_mode) == mode
        return stream.read(max_bytes + 1)


def do_cold_install(digest, replay=False):
    uid = os.getuid()
    assert uid == os.geteuid() != 0
    assert set(os.environ) <= {"HOME", "PATH", "LANG"}
    assert HOME.resolve(strict=True) == HOME and CONSUMER.resolve(strict=True) == CONSUMER
    assert not list(CONSUMER.iterdir())
    assert bool(list(HOME.iterdir())) == replay
    assert HOME.stat().st_uid == CONSUMER.stat().st_uid == uid
    assert HOME.stat().st_dev != CONSUMER.stat().st_dev
    if not replay:
        with tempfile.TemporaryDirectory(prefix=".noexec-", dir=HOME) as d:
            canary = Path(d) / "inert"
            canary.write_bytes(b"#!/bin/false\n")
            canary.chmod(0o500)
            try:
                subprocess.run([str(canary)], check=False, timeout=2)
            except OSError as exc:
                assert exc.errno == errno.EACCES
            else:
                raise AssertionError("staging filesystem permitted inert execution")
    data = pinned_read(PACK, 2_000_000, 0)
    expected_version, cli_digest = exact_package(data, digest)
    # Consumer is executable; only the installed-browser disk (HOME) is noexec.
    # All invoked commands and subcommands are closed and do not include open.
    env = {"PATH": str(NODE.parent) + ":/usr/bin:/bin", "LANG": "C.UTF-8",
           "HOME": str(CONSUMER), "CHVM_HOME": str(HOME), "CI": "1",
           "CHVM_DISABLE_UPDATE_CHECK": "1"}
    def run(*args, timeout=45):
        result = subprocess.run([str(x) for x in args], env=env, check=False, capture_output=True,
                                text=True, timeout=timeout, cwd=CONSUMER)
        assert result.returncode == 0 and len(result.stdout) <= 8192
        return result.stdout.strip()
    assert run(NODE, "--version") == "v22.24.0"
    assert run(NODE, NPM, "--version") == "10.9.9"
    run(NODE, NPM, "install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund",
        "--no-save", "--no-package-lock", "--prefix", CONSUMER, PACK)
    assert pinned_read(PACK, 2_000_000, 0) == data
    cli = CONSUMER / "node_modules/.bin/chvm"
    cli_file = CONSUMER / "node_modules/chvm/dist/cli.cjs"
    assert cli.is_symlink() and cli.resolve(strict=True) == cli_file
    assert hashlib.sha256(pinned_read(cli_file, 12_000_000, uid)).hexdigest() == cli_digest
    assert run(cli, "--version") == expected_version
    assert bool(list(HOME.iterdir())) == replay
    target = ("93", "--provider", PROVIDER)
    if not replay:
        run(cli, "install", *target, timeout=360)
    install = HOME / "providers" / PROVIDER / VERSION
    expected = install / "chrome-linux/chrome"
    receipt_file = install / "verified-artifact.json"
    receipt = pinned_read(receipt_file, 1024, uid, 0o400)
    assert receipt == json.dumps(RECEIPT, separators=(",", ":")).encode()
    lookup = json.loads(run(cli, "which", *target, "--json"))
    assert lookup == dict(schemaVersion=1, provider=PROVIDER, versionLabel=VERSION,
                          revision=REVISION, executablePath=str(expected))
    assert pinned_read(receipt_file, 1024, uid, 0o400) == receipt
    with os.fdopen(os.open(expected, os.O_RDONLY | os.O_NOFOLLOW), "rb") as stream:
        s = os.fstat(stream.fileno())
        assert s.st_uid == uid and s.st_nlink == 1 and s.st_dev == HOME.stat().st_dev
        assert stat.S_ISREG(s.st_mode) and stat.S_IMODE(s.st_mode) == 0o500 and s.st_size == 295836368
        digest_exe = hashlib.sha256()
        while chunk := stream.read(1 << 20):
            digest_exe.update(chunk)
        assert digest_exe.hexdigest() == EXECUTABLE_SHA
    assert not (HOME / "installed.json").exists()
    assert not (HOME / "providers" / PROVIDER / "launch-profiles").exists()


def self_test():
    manifest = {"name": "chvm", "version": "1.21.4", "bin": {"chvm": "./dist/cli.cjs"}}
    def create(rows):
        b = io.BytesIO()
        with tarfile.open(fileobj=b, mode="w:gz") as tar:
            for name, data, kind in rows:
                i = tarfile.TarInfo(name)
                i.size, i.type = len(data), kind
                tar.addfile(i, io.BytesIO(data))
        return b.getvalue()
    m = "package/package.json"
    rows = [(p, json.dumps(manifest).encode() if p == m else b"inert", tarfile.REGTYPE)
            for p in sorted(MEMBERS)]
    b = create(rows)
    assert exact_package(b, hashlib.sha256(b).hexdigest())[0] == "1.21.4"
    for trial in [rows[:-1], rows + [rows[0]], rows + [("package/unexpected", b"x", tarfile.REGTYPE)],
                  [x for x in rows if x[0] != m] + [(m, b"", tarfile.SYMTYPE)],
                  [(p, json.dumps(manifest | {"dependencies":{"extra":"1"}}).encode(), k) if p == m
                   else (p, d, k) for p,d,k in rows]]:
        bad = create(trial)
        try:
            exact_package(bad, hashlib.sha256(bad).hexdigest())
        except AssertionError:
            pass
        else:
            raise AssertionError("bad package accepted")
    try:
        exact_package(b, "0" * 64)
    except AssertionError:
        pass
    else:
        raise AssertionError("wrong package digest accepted")
    print("Exact packed input contract accepts inert normal shape and rejects six negatives")


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["--self-test"]:
            self_test()
        elif len(sys.argv) == 4 and sys.argv[1] == "--check-pack":
            candidate = Path(sys.argv[2])
            with os.fdopen(os.open(candidate, os.O_RDONLY | os.O_NOFOLLOW), "rb") as src:
                exact_package(src.read(2_000_001), sys.argv[3])
        elif len(sys.argv) == 3 and sys.argv[1] in {"cold", "replay"}:
            do_cold_install(sys.argv[2], replay=(sys.argv[1] == "replay"))
        else:
            raise AssertionError("closed cold-install entry point")
    except (AssertionError, KeyError, OSError, ValueError, tarfile.TarError, subprocess.TimeoutExpired):
        raise SystemExit("Packed cold install/which preflight refused.") from None
