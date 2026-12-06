"""Warm new-process locator latency, Linux x64 with simulated macOS dispatch.

Use the independently verified npm CLI bundle and built Go/Rust candidates:
  python3 benchmark.py path/to/cli.cjs path/to/go-locator path/to/chvm_locator_probe
Pass --ts path/to/ts-locator.cjs to include the narrow TypeScript control.
The toy fixture contains no runnable browser and never touches the caller's home.
"""
import argparse
import itertools
import json
import math
import os
from pathlib import Path
import platform
import random
import shutil
import statistics
import subprocess
import tempfile
import time

REVISION = "1465706"
LABEL = "138.0.7204.185"
SAMPLES_PER_COMMAND = 120


def snapshot(home):
    return {
        str(path.relative_to(home)): path.read_bytes() if path.is_file() else None
        for path in home.rglob("*")
    }


def experiment(root, node, cli, go, rust, ts=None):
    home, cwd = root / "home with spaces", root / "different cwd"
    cwd.mkdir()
    install = home / "installs" / "current"
    executable = install / "Contents/MacOS/Chromium"
    executable.parent.mkdir(parents=True)
    executable.write_bytes(b"locator fixture only; do not launch")
    executable.chmod(0o700)
    (home / "installed.json").write_text(json.dumps({
        LABEL: {"revision": REVISION, "path": str(install)}
    }), encoding="utf-8")
    preload = root / "simulated-host.cjs"
    preload.write_text(
        "require('node:path');\n"
        "Object.defineProperty(process, 'platform', {value:'darwin'});\n"
        "Object.defineProperty(process, 'arch', {value:'arm64'});\n",
        encoding="utf-8",
    )
    commands = {"npm-cli": [node, "--require", str(preload), str(cli)],
                "go": [str(go)], "rust": [str(rust)]}
    if ts is not None:
        commands["ts-control"] = [node, "--require", str(preload), str(ts)]
    unset = {"CHVM_HOME", "CHVM_LOCATOR_SIMULATE_MAC", "NODE_OPTIONS",
             "NODE_PATH", "GODEBUG", "GOMAXPROCS", "RUST_LOG", "RUST_BACKTRACE"}
    base = {k: v for k, v in os.environ.items() if k not in unset}
    base["CHVM_HOME"] = str(home)
    expected = {"schemaVersion": 1, "provider": "chromium-snapshot",
                "versionLabel": LABEL, "revision": REVISION,
                "executablePath": str(executable.resolve())}

    def run(key):
        env = base | {"CHVM_LOCATOR_SIMULATE_MAC": "1"} if key in {"go", "rust"} else base
        start = time.perf_counter_ns()
        proc = subprocess.run(commands[key] + ["which", REVISION, "--json"],
                              cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                              capture_output=True, timeout=5)
        elapsed_ms = (time.perf_counter_ns() - start) / 1e6
        if proc.returncode or proc.stderr or json.loads(proc.stdout) != expected:
            raise RuntimeError(f"{key} did not return the expected v1 result")
        return elapsed_ms

    initial = snapshot(home)
    order = list(itertools.permutations(commands))
    for turn in order:
        for key in turn:
            run(key)
    rng = random.Random(20261206)
    observed = {key: [] for key in commands}
    for _ in range(SAMPLES_PER_COMMAND // len(order)):
        rng.shuffle(order)
        for turn in order:
            for key in turn:
                observed[key].append(run(key))
    if snapshot(home) != initial:
        raise RuntimeError("observed fixture state changed")
    return {key: {"n": len(data), "median_ms": round(statistics.median(data), 3),
                  "p95_ms": round(sorted(data)[math.ceil(.95 * len(data)) - 1], 3)}
            for key, data in observed.items()}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("cli", "go", "rust"):
        parser.add_argument(name, type=Path)
    parser.add_argument("--ts", type=Path, help="include the narrow TypeScript control bundle")
    args = parser.parse_args()
    node = shutil.which("node")
    if not node or platform.system() != "Linux" or platform.machine() != "x86_64":
        parser.error("requires Node on Linux x64; this is not a native macOS test")
    paths = [getattr(args, k).resolve(strict=True) for k in ("cli", "go", "rust")]
    with tempfile.TemporaryDirectory(prefix="chvm locator benchmark ") as work:
        data = experiment(Path(work).resolve(), node, *paths,
                          ts=args.ts.resolve(strict=True) if args.ts is not None else None)
    print(json.dumps({"mode": "Linux x64, simulated macOS dispatch",
                      "node": subprocess.check_output([node, "--version"], text=True).strip(),
                      "results": data}, indent=2))
