"""Compare full CLI exit cost using the exact installed npm bundle."""
from collections import Counter
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
from statistics import median
import subprocess
import sys
import tempfile
import time

shim, package = map(Path, sys.argv[1:])
preload = Path(__file__).with_name("exit-cost.cjs")
bin_relpath = Path("dist/cli.cjs")
helper_name = "chvm-diagnostics-macos-arm64"
blocks = 60
warmup = 4
# Broken test conditions fail. The numeric performance targets are reported,
# not silently promoted to release gates: decide from all four allocations.
provisional_helper_p95_ms = 10
proposed_exit_p95_ms = 20
proposed_paired_wall_p95_ms = 50

assert shim.is_symlink() and shim.resolve() == (package / bin_relpath).resolve()
assert not os.path.isabs(os.readlink(shim))
assert (package / "dist" / helper_name).is_file()


def ms(ns):
    return ns / 1_000_000


def p95(values):
    return sorted(values)[math.ceil(0.95 * len(values)) - 1]


def summarize(values):
    return {"count": len(values), "p50Ms": round(median(values), 3), "p95Ms": round(p95(values), 3)}


def run(path, cmd, overrides=None):
    read, write = os.pipe()
    try:
        start = time.monotonic_ns()
        try:
            result = subprocess.run(
                [path, *cmd], env={**env, **(overrides or {}), "CHVM_FIXTURE_EXIT_FD": str(write)},
                stdin=subprocess.DEVNULL, capture_output=True, timeout=5, pass_fds=(write,),
            )
        finally:
            os.close(write)
        wall = ms(time.monotonic_ns() - start)
        raw = os.read(read, 1025)
        assert 0 < len(raw) <= 1024 and raw.endswith(b"\n")
        receipt = json.loads(raw)
        assert os.read(read, 1) == b""
        return (result.returncode, result.stdout, result.stderr), receipt, wall
    finally:
        os.close(read)


with tempfile.TemporaryDirectory(prefix="chvm-exit-benchmark.", dir=Path.home()) as tmp:
    root = Path(tmp)
    control_modules = root / "control" / "node_modules"
    control_package = control_modules / "chvm"
    shutil.copytree(package, control_package,
                    ignore=lambda directory, _: [helper_name] if Path(directory) == package / "dist" else [])
    control_shim = control_modules / ".bin/chvm"
    control_shim.parent.mkdir(mode=0o700)
    control_shim.symlink_to(os.readlink(shim))
    assert control_shim.resolve() == (control_package / bin_relpath).resolve()

    def digest(path):
        return hashlib.sha256(path.read_bytes()).digest()

    for relpath in (bin_relpath, Path("package.json")):
        assert digest(package / relpath) == digest(control_package / relpath)
    assert not (control_package / "dist" / helper_name).exists()

    home = root / "home"
    home.mkdir(mode=0o700)
    (home / "available.mac_arm.json").write_text(
        '[{"version":"138.0.7204.185","chromium_main_branch_position":1465706,"channel":"Stable"}]'
    )
    env = {k: v for k, v in os.environ.items() if k.lower() not in {
        "http_proxy", "https_proxy", "all_proxy", "no_proxy", "node_options",
    } and not k.startswith("CHVM_")}
    env.update(CHVM_HOME=str(home), CI="true", NO_COLOR="1", CHVM_ERROR_REPORTING="0",
               CHVM_PRIVATE_MAC_DIAGNOSTICS_REHEARSAL="1",
               NODE_OPTIONS="--require=" + str(preload))

    # Cached success and a deterministic failure are separate cohorts. ABBA
    # cancels a linear scheduling trend within each block; BAAB in alternate
    # blocks switches direction. Compare within blocks, never across hosts.
    expected = {}
    total_failures = Counter()
    for label, cmd, code in (("cachedUpdate", ["update"], 0),
                             ("failedOpen", ["open", "inert-fixture-selector"], 1)):
        baseline, receipt, _ = run(control_shim, cmd)
        assert baseline[0] == code and receipt["calls"] == []
        expected[label] = baseline
        stats = {k: [] for k in ("helper", "withExit", "withoutExit", "pairedWall", "pairedExit")}
        failures = Counter()
        accepted = 0
        for index in range(blocks + warmup):
            order = (True, False, False, True) if index % 2 == 0 else (False, True, True, False)
            observed = {True: [], False: []}
            for enabled in order:
                outcome, sample, wall = run(shim if enabled else control_shim, cmd)
                assert outcome == baseline
                calls = sample["calls"]
                assert 0 < sample["exitNs"] and len(calls) == int(enabled)
                if enabled:
                    c = calls[0]
                    assert (c["operation"], c["timeoutMs"]) == ("write-v1", 45)
                    assert 0 < c["elapsedNs"] <= sample["exitNs"]
                    if c["category"] != "accepted":
                        failures[c["category"]] += 1
                    elif index >= warmup:
                        accepted += 1
                observed[enabled].append((sample, wall))
            if index >= warmup:
                for mode, history in ((True, "withExit"), (False, "withoutExit")):
                    stats[history].extend(ms(sample["exitNs"]) for sample, _ in observed[mode])
                stats["helper"].extend(ms(sample["calls"][0]["elapsedNs"]) for sample, _ in observed[True])
                stats["pairedExit"].append(
                    median(ms(sample["exitNs"]) for sample, _ in observed[True])
                    - median(ms(sample["exitNs"]) for sample, _ in observed[False])
                )
                stats["pairedWall"].append(
                    median(wall for _, wall in observed[True])
                    - median(wall for _, wall in observed[False])
                )

        total_failures.update(failures)
        print(json.dumps({"cohort": label, "abBlocks": blocks, "acceptedWrites": accepted,
                          "failuresIncludingWarmup": dict(sorted(failures.items())),
                          **{key: summarize(value) for key, value in stats.items()},
                          "criteriaMet": {
                              "originalHelperP95": p95(stats["helper"]) <= provisional_helper_p95_ms,
                              "proposedFullExitP95": p95(stats["withExit"]) <= proposed_exit_p95_ms,
                              "proposedPairedWallP95": p95(stats["pairedWall"]) <= proposed_paired_wall_p95_ms,
                          }}), flush=True)

    store = home / "command-diagnostics-macos-v1"
    records = sorted(store.glob("slot-*"))
    assert len(records) == 16 and all(path.is_file() and not path.is_symlink() for path in records)

    def history():
        return {path.name: (path.read_bytes(), path.stat().st_mtime_ns) for path in records}

    before = history()
    denied, sample, _ = run(shim, ["open", "inert-fixture-selector"], {"CHVM_FIXTURE_EXIT_STALL": "1"})
    assert denied == expected["failedOpen"] and len(sample["calls"]) == 1
    c = sample["calls"][0]
    assert (c["operation"], c["timeoutMs"], c["category"], c["status"], c["code"], c["signal"]) == (
        "write-v1", 45, "deadline-killed", None, "ETIMEDOUT", "SIGKILL"
    )
    # Harness guard, not a guarantee for all scheduler/kernel conditions.
    assert 40 <= ms(c["elapsedNs"]) <= ms(sample["exitNs"]) < 1000
    assert history() == before
    print(json.dumps({"stalledWriteMs": round(ms(c["elapsedNs"]), 3),
                      "fullExitMs": round(ms(sample["exitNs"]), 3), "unchangedHistory": True}), flush=True)

    assert not total_failures, "a normal diagnostic write was not accepted"
