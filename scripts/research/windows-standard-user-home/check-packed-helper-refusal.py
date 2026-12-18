"""Private exact-byte npm fixture; no network, native executable or real CLI."""
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile

MEMBER = "chvm-storage-win32-x64.exe"
PACKAGE = "chvm-m70-refusal-fixture"
DOCS = ["README.md", "CHANGELOG.md", "LICENSE"]


def require(condition, msg):
    if not condition:
        raise RuntimeError(msg)


def main(root, specimen, node, npm):
    root.mkdir()  # must be a fresh child of the caller's disposable proof slot
    root = root.resolve()
    image = specimen.read_bytes()
    require(256 <= len(image) <= 4 * 1024 * 1024, "invalid fixture image length")
    template = Path(__file__).with_name("packed-helper-refusal.cjs").read_text(encoding="utf8")
    require(template.count("__EXACT_FIXTURE_SHA256__") == 1, "missing exact fixture digest token")
    code = template.replace("__EXACT_FIXTURE_SHA256__", sha256(image).hexdigest())
    tripwire = root / "deny-process.cjs"
    tripwire.write_text("""
const api = require('node:child_process');
for (const name of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork']) {
  api[name] = () => { process.stderr.write('unexpected child process'); process.exit(91); };
}
require('node:module').syncBuiltinESMExports();
""", encoding="utf8")
    shadow = root / "outside-package"
    shadow.mkdir()
    (shadow / MEMBER).write_bytes(image)
    env = {k: v for k, v in os.environ.items()
           if not k.lower().startswith("npm_") and k.upper() != "NODE_OPTIONS"}

    def npm_offline(*args, cwd):
        command = [str(node), str(npm), *args, "--offline", "--ignore-scripts", "--no-audit",
                   "--no-fund", "--cache", str(root / "npm-cache")]
        result = subprocess.run(command, cwd=cwd, env=env, capture_output=True, check=False, timeout=45)
        require(result.returncode == 0, "offline npm pack/install failed")

    def seal(kind, payload):
        slot = root / kind
        package = slot / "source"
        installed = slot / "installed"
        (package / "dist").mkdir(parents=True)
        installed.mkdir()
        files = [*DOCS, "dist/cli.cjs"]
        if payload is not None:
            files += [f"dist/{MEMBER}"]
            (package / "dist" / MEMBER).write_bytes(payload)
        (package / "package.json").write_text(json.dumps({
            "name": PACKAGE, "version": "0.0.0", "private": True,
            "bin": {"chvm-m70-refusal-fixture": "./dist/cli.cjs"}, "files": files,
        }), encoding="utf8")
        (package / "dist" / "cli.cjs").write_text(code, encoding="utf8")
        for name in DOCS:
            (package / name).write_text("Private inert refusal fixture only\n", encoding="utf8")
        npm_offline("pack", "--pack-destination", str(slot), cwd=package)
        tarball = slot / f"{PACKAGE}-0.0.0.tgz"
        checksum = sha256(tarball.read_bytes()).digest()
        members = {"package/" + name for name in ["package.json", *files]}
        with tarfile.open(tarball, "r:gz") as entries:
            listing = entries.getmembers()
            require(len(listing) == len(members) and all(m.isfile() for m in listing) and
                    {m.name for m in listing} == members, "unexpected sealed fixture member list")
        npm_offline("install", "--no-save", "--package-lock=false", str(tarball), cwd=installed)
        require(sha256(tarball.read_bytes()).digest() == checksum, "sealed fixture tar digest changed")
        bin_file = installed / "node_modules" / PACKAGE / "dist" / "cli.cjs"
        require(bin_file.is_file(), "offline-installed fixture bin absent")
        shutil.rmtree(package)  # prove the tested bin is not the source entry
        return bin_file

    def expect(bin_file, expected):
        child_env = env | {"PATH": str(shadow)}
        result = subprocess.run([str(node), "--require", str(tripwire), str(bin_file), "install", "70"],
                                env=child_env, cwd=shadow, capture_output=True, check=False, timeout=8)
        require(result.returncode == 65 and not result.stderr and
                result.stdout == f"M70_PACK_REFUSED={expected}\n".encode(), f"wrong refusal: {expected}")

    expect(seal("absent", None), "absent")
    bin_file = seal("unsigned", image)
    fixed = bin_file.with_name(MEMBER)
    require(fixed.read_bytes() == image, "offline installed helper bytes changed")
    expect(bin_file, "unsigned")
    fixed.write_bytes(image[:-1] + bytes([image[-1] ^ 1]))
    expect(bin_file, "digest-mismatch")
    fixed.write_bytes(image)
    os.link(fixed, bin_file.with_name("outside-fixed-member.test"))
    expect(bin_file, "non-direct")
    print("M70_PACK_HELPER_REFUSAL: offline installed fixed-member fixture; absent, "
          "unsigned, changed and non-direct refused; zero child launches.")


if __name__ == "__main__":
    main(*(Path(arg).resolve() for arg in sys.argv[1:]))
