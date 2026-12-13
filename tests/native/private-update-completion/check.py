"""Exact offline npm entry point, zero live feedback or browser launch."""
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
import time

shim, helper = map(Path, sys.argv[1:3])
supported = sys.argv[3] == "supported"
preload = Path(__file__).with_name("offline.cjs")


def joined(receipt, expected_code, expected_signal):
    started, ended = map(json.loads, receipt.read_text().splitlines())
    assert started["type"] == "spawn" and started["pid"] > 1
    assert ended == {"type": "close", "code": expected_code, "signal": expected_signal}
    try:
        os.kill(started["pid"], 0)  # Probe only; never signal an external process.
    except ProcessLookupError:
        return
    raise AssertionError("native child was not reaped")


with tempfile.TemporaryDirectory(prefix="chvm-private-update-join.", dir=Path.home()) as tmp:
    root = Path(tmp)
    home = root / "home"
    home.mkdir(mode=0o700)
    store = home / "command-diagnostics-macos-v1"
    (home / "available.mac_arm.json").write_text(
        '[{"version":"138.0.7204.185","chromium_main_branch_position":1465706,"channel":"Stable"}]'
    )
    env = {k: v for k, v in os.environ.items() if k.lower() not in {
        "http_proxy", "https_proxy", "all_proxy", "no_proxy", "node_options",
    } and not k.startswith("CHVM_")}
    env.update(CHVM_HOME=str(home), NO_COLOR="1", CI="true", CHVM_ERROR_REPORTING="0",
               NODE_OPTIONS="--require=" + str(preload))

    def run(label, args, enabled=False, **extras):
        test_receipt = root / (label + ".jsonl")
        overrides = {"CHVM_PRIVATE_MAC_DIAGNOSTICS_REHEARSAL": "1"} if enabled else {}
        started = time.monotonic()
        p = subprocess.run([str(shim), "update", *args], check=False, capture_output=True,
                           env={**env, **overrides, **extras,
                                "CHVM_FIXTURE_COMPLETION_RECEIPT": str(test_receipt)},
                           stdin=subprocess.DEVNULL, timeout=5)
        return (p.returncode, p.stdout, p.stderr), test_receipt, (time.monotonic() - started) * 1000

    ok, receipt, _ = run("off-ok", [])
    assert ok[0] == 0 and b"Using cached list" in ok[1] and ok[2] == b""
    assert not receipt.exists() and not store.exists()
    failure, receipt, _ = run("off-failed", ["--force"])
    assert failure[0] == 1 and b"Failed to update:" in failure[2] and b"Error:" in failure[2]
    assert not receipt.exists() and not store.exists()

    blocked = 0
    for label, args, expected in (("on-ok", [], ok), ("on-failed", ["--force"], failure)):
        actual, receipt, elapsed = run(label, args, True)
        assert actual == expected, "primary command result changed"
        if supported and not receipt.exists():
            gate = Path(str(receipt) + ".gate")
            assert gate.exists(), "eligible completion did not reach the signal-ownership check"
            (observation,) = map(json.loads, gate.read_text().splitlines())
            assert observation["sigint"] or observation["sigterm"], "eligible completion reached the check without competing listeners"
            print(json.dumps({"case": label, "existingSignalHandlers": observation,
                              "liveHelperStarted": False}), flush=True)
            blocked += 1
        elif supported:
            joined(receipt, 0, None)
        else:
            assert not receipt.exists() and not store.exists()
        print(json.dumps({"case": label, "wholeCommandMs": round(elapsed, 2),
                          "helperJoined": supported}), flush=True)

    if not supported:
        print("Older macOS: no helper attempted, including after explicit opt-in.")
        sys.exit(0)

    assert blocked == 0, "typed update completion cannot skip the installed CLI's signal handlers"

    def history():
        return subprocess.check_output([helper, "read-v1", home], env={}, timeout=3)

    rows = history()
    assert re.fullmatch(rb"1\tupdate\tcommand-failed\t[0-9]+\n1\tupdate\tok\t[0-9]+\n", rows)
    actual, receipt, elapsed = run("stall", ["--force"], True, CHVM_FIXTURE_COMPLETION_STALL="1")
    assert actual == failure and history() == rows
    joined(receipt, None, "SIGKILL")
    print(json.dumps({"case": "forced-stall", "wholeCommandMs": round(elapsed, 2),
                      "childReaped": True, "unchangedHistory": True}), flush=True)

    for sig in ("SIGINT", "SIGTERM"):
        interrupted, receipt, _ = run("interrupt-" + sig, [], True,
                                      CHVM_FIXTURE_COMPLETION_SIGNAL=sig)
        assert interrupted == (-getattr(signal, sig), ok[1], ok[2])
        joined(receipt, None, "SIGKILL")
        assert history() == rows
    print("SIGINT/SIGTERM preserved after joining the killed child; no additional history or network.", flush=True)
