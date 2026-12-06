"""Validate the neutral locator contract against the official CLI artifact.

Run: python3 baseline.py /path/to/npm-package/dist/cli.cjs
Optional --simulate-mac on Linux: test the macOS branch on local POSIX I/O.
Windows native runs use the nested executable layout. Candidates named with
--candidate go or --candidate rust pin any known differential outcomes.
No browser is launched.
"""
import argparse
import copy
import json
import os
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
ERROR_MARKERS = {
    "not_found": "No installed Chromium snapshot matches",
    "invalid_registry": "Invalid installed Chromium registry",
    "unreadable_registry": "Could not read the installed Chromium registry",
    "ambiguous": "Multiple installations record this revision",
    "invalid_selector": "Provide an exact installed Chromium revision",
    "outside_install_root": "outside the chvm installs directory",
    "missing_install": "The installed Chromium directory is missing",
    "invalid_record": "The installed Chromium record is invalid",
}


def files_at(root):
    return {str(p.relative_to(root)): p.read_bytes() for p in root.rglob("*") if p.is_file()}


def exercise(case, root, cli, mac, simulate, candidate=None):
    home = root / "home with spaces"
    install = home / "installs" / "current"
    executable = install / ("Contents/MacOS/Chromium" if mac else "chrome-win/chrome.exe")
    executable.parent.mkdir(parents=True)
    executable.write_bytes(b"locator fixture only; do not launch")
    executable.chmod(0o700)
    other = root / "unrelated cwd"
    other.mkdir()
    (home / "unmanaged").mkdir()
    available = [{"version": "138.0.7204.185", "chromium_main_branch_position": 1465707}]
    (home / "available.json").write_text(json.dumps(available) if case.get("catalogRemap") else "not a catalog")
    if "raw" in case:
        (home / "installed.json").write_text(case["raw"])
    elif "registry" in case:
        records = copy.deepcopy(case["registry"])
        if isinstance(records, dict):
            for record in records.values():
                if isinstance(record, dict) and "path" in record:
                    # Install receipt spelling is input: do not lexically resolve it here.
                    stored = str(home) + os.sep + record["path"].replace("/", os.sep)
                    if case.get("verifyCaseAlias"):
                        assert stored != str(install) and Path(stored).samefile(install), (
                            "Windows case-alias fixture requires a case-insensitive fixture directory"
                        )
                    record["path"] = stored
        (home / "installed.json").write_text(json.dumps(records))
    before = files_at(home)
    command = [] if candidate else ["node"]
    if simulate and not candidate:
        preload = root / "simulated-host.cjs"
        preload.write_text("require('node:path');\n"
                           "Object.defineProperty(process, 'platform', {value:'darwin'});\n"
                           "Object.defineProperty(process, 'arch', {value:'arm64'});\n")
        command += ["--require", str(preload)]
    command += [str(cli), "which", case["query"], "--json"]
    env = {k: v for k, v in os.environ.items() if k not in ("NODE_OPTIONS", "CHVM_HOME", "CHVM_LOCATOR_SIMULATE_MAC")}
    env["CHVM_HOME"] = str(home)
    if candidate and simulate:
        env["CHVM_LOCATOR_SIMULATE_MAC"] = "1"
    run = subprocess.run(command, cwd=other, env=env,
                         timeout=15, capture_output=True, text=True)
    name = case["name"]
    assert files_at(home) == before and not (home / "profiles").exists() and not (home / "tmp").exists(), name
    divergent_error = case.get("candidateErrors", {}).get(candidate)
    if "success" in case and not divergent_error:
        label, revision = case["success"]
        assert run.returncode == 0 and run.stderr == "", (name, run.stderr)
        assert json.loads(run.stdout) == {
            "schemaVersion": 1, "provider": "chromium-snapshot", "versionLabel": label,
            "revision": revision, "executablePath": str(executable.resolve()),
        }, (name, run.stdout)
    else:
        assert run.returncode == 1 and run.stdout == "", (name, run.stdout, run.stderr)
        expected_error = divergent_error or case["error"]
        assert ERROR_MARKERS[expected_error] in run.stderr, (name, run.stderr)
    if divergent_error:
        print(f"{name}: expected {candidate} divergence ({divergent_error}; baseline expects success)")
    else:
        print(f"{name}: passed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cli", type=Path)
    parser.add_argument("--simulate-mac", action="store_true")
    parser.add_argument("--candidate", choices=("go", "rust"), help="run the named compiled candidate, not the npm CLI")
    args = parser.parse_args()
    cli = args.cli.resolve(strict=True)
    platform, arch = subprocess.check_output(
        ["node", "-p", "[process.platform,process.arch].join('/')"], text=True).strip().split("/")
    is_native = (platform, arch) in (("darwin", "arm64"), ("win32", "x64"))
    if not is_native and not (args.simulate_mac and platform == "linux"):
        parser.error("use native macOS ARM64/Windows x64 or explicitly choose Linux simulation")
    if is_native and args.simulate_mac:
        parser.error("the simulation flag is only for Linux")
    cases = json.loads((HERE / "cases.json").read_text())
    print(f"Host: {platform}/{arch}" + (" (simulated macOS dispatch on real Linux filesystem)" if args.simulate_mac else " (native dispatch)"))
    mac = platform == "darwin" or args.simulate_mac
    layout = "mac" if mac else "win"
    applicable = [case for case in cases if case.get("layout", layout) == layout]
    divergences = 0
    for case in applicable:
        with tempfile.TemporaryDirectory(prefix="chvm locator corpus ") as work:
            exercise(case, Path(work).resolve(), cli, mac, args.simulate_mac, args.candidate)
        divergences += bool(case.get("candidateErrors", {}).get(args.candidate))
    engine = args.candidate or "packaged"
    matched = len(applicable) - divergences
    print(f"{engine}: {matched}/{len(applicable)} which fixture outcomes match baseline expectations; "
          f"{divergences} expected divergences verified")
