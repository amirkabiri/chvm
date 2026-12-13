"""Separate subprocess and same-byte storage costs without weakening production."""
from collections import Counter
import itertools
import json
import math
import os
from pathlib import Path
from statistics import median
import subprocess
import sys
import tempfile
import time

shim, package = map(Path, sys.argv[1:])
preload = Path(__file__).with_name("exit-cost.cjs")
assert shim.is_symlink() and shim.resolve() == (package / "dist/cli.cjs").resolve()
assert (package / "dist/chvm-diagnostics-macos-arm64").is_file()

phases = ("write", "parse-only", "inline")
orders = tuple(itertools.permutations(phases))
blocks = 48
assert blocks % len(orders) == 0


def summary(values):
    return {"count": len(values), "p50Ms": round(median(values), 3),
            "p95Ms": round(sorted(values)[math.ceil(0.95 * len(values)) - 1], 3)}


def run(cmd, mode="write", stall=False):
    read, write = os.pipe()
    run_env = {**env, "CHVM_FIXTURE_EXIT_FD": str(write), "CHVM_FIXTURE_EXIT_PHASE": mode,
               "CHVM_FIXTURE_EXIT_STALL": "1" if stall else "0"}
    try:
        started = time.monotonic_ns()
        try:
            result = subprocess.run([shim, *cmd], env=run_env, stdin=subprocess.DEVNULL,
                                    capture_output=True, pass_fds=(write,), timeout=5)
        finally:
            os.close(write)
        wall = (time.monotonic_ns() - started) / 1_000_000
        raw = os.read(read, 1025)
        assert 0 < len(raw) <= 1024 and raw.endswith(b"\n") and os.read(read, 1) == b""
        receipt = json.loads(raw)
        (call,) = receipt["calls"]
        assert call["phase"] == ("forced-stall" if stall else mode)
        assert call["operation"] == "write-v1" and call["timeoutMs"] == 45
        assert 0 < call["elapsedNs"] <= receipt["exitNs"]
        return (result.returncode, result.stdout, result.stderr), call, receipt["exitNs"] / 1_000_000, wall
    finally:
        os.close(read)


with tempfile.TemporaryDirectory(prefix="chvm-private-exit-phases.", dir=Path.home()) as tmp:
    home = Path(tmp) / "home"
    home.mkdir(mode=0o700)
    store = home / "command-diagnostics-macos-v1"
    (home / "available.mac_arm.json").write_text(
        '[{"version":"138.0.7204.185","chromium_main_branch_position":1465706,"channel":"Stable"}]'
    )
    env = {key: value for key, value in os.environ.items() if key.lower() not in {
        "http_proxy", "https_proxy", "all_proxy", "no_proxy", "node_options",
    } and not key.startswith("CHVM_")}
    env.update(CHVM_HOME=str(home), CI="true", NO_COLOR="1", CHVM_ERROR_REPORTING="0",
               CHVM_PRIVATE_MAC_DIAGNOSTICS_REHEARSAL="1", NODE_OPTIONS="--require=" + str(preload))

    def snapshot():
        # Outside the stopwatch, equal on each arm. No record content is used
        # or logged. A replacement staged before rename has a distinct inode
        # while its previous victim still exists.
        result = {}
        for path in store.glob("slot-*"):
            assert path.is_file() and not path.is_symlink()
            st = path.stat()
            result[path.name] = (st.st_ino, st.st_mtime_ns)
        assert len(result) <= 16
        return result

    for _ in range(16):
        output, call, _, _ = run(["update"])
        assert output[0] == 0 and call["category"] == "accepted"
    assert len(snapshot()) == 16

    all_unexpected = Counter()
    for label, cmd, wanted_code in (("cachedUpdate", ["update"], 0),
                                   ("failedOpen", ["open", "inert-fixture-selector"], 1)):
        reference, call, _, _ = run(cmd, "inline")
        assert reference[0] == wanted_code and call["category"] == "accepted"
        measurements = {mode: {"exit": [], "dispatch": [], "wall": []} for mode in phases}
        diffs = {"childMinusInline": [], "storageMinusParse": [], "wallStorageMinusParse": []}
        observed = {mode: Counter() for mode in phases}
        for index in range(blocks):
            per_block = {}
            for mode in orders[index % len(orders)]:
                before = snapshot()
                output, call, exit_ms, wall = run(cmd, mode)
                after = snapshot()
                assert output == reference and len(after) == 16
                changes = sum(after[key] != before[key] for key in before)
                assert changes <= 1
                if mode != "write":
                    assert changes == 0, "storage-free control touched the ring"
                category = call["category"]
                observed[mode][category + ("-committed" if changes else "-no-commit")] += 1
                if category != "accepted" or (mode == "write" and not changes):
                    all_unexpected[mode + ":" + category] += 1
                sample = {"exit": exit_ms, "dispatch": call["elapsedNs"] / 1_000_000, "wall": wall}
                per_block[mode] = sample
                for metric, value in sample.items():
                    measurements[mode][metric].append(value)
            diffs["childMinusInline"].append(per_block["parse-only"]["dispatch"] - per_block["inline"]["dispatch"])
            diffs["storageMinusParse"].append(per_block["write"]["dispatch"] - per_block["parse-only"]["dispatch"])
            diffs["wallStorageMinusParse"].append(per_block["write"]["wall"] - per_block["parse-only"]["wall"])
        print(json.dumps({"cohort": label, "matchBlocks": blocks,
                          "perMode": {mode: {k: summary(v) for k, v in vals.items()}
                                      for mode, vals in measurements.items()},
                          "paired": {k: summary(v) for k, v in diffs.items()},
                          "outcomes": {mode: dict(sorted(vals.items())) for mode, vals in observed.items()}}),
              flush=True)

    before = snapshot()
    stalled_output, stalled, stalled_exit, _ = run(cmd, stall=True)
    assert stalled_output == reference and snapshot() == before
    assert stalled["category"] == "deadline-killed" and stalled["signal"] == "SIGKILL"
    assert 40 <= stalled["elapsedNs"] / 1_000_000 <= stalled_exit < 1000
    pid = stalled["fixtureChild"]
    assert isinstance(pid, int) and pid > 1
    try:
        os.kill(pid, 0)  # Check only; the fixture never targets an external process.
    except ProcessLookupError:
        pass
    else:
        raise AssertionError("forced inert child was not reaped")
    print(json.dumps({"forcedStallExitMs": round(stalled_exit, 3), "childReaped": True,
                      "unchangedHistory": True, "failedOrUnconfirmed": dict(sorted(all_unexpected.items()))}),
          flush=True)
    assert not all_unexpected, "a normal/parse-only diagnostic call failed or a write remained unconfirmed"
