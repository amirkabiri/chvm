"""Only synthetic rows in a disposable private home; no live requests."""
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

root_package, wrong, sha = sys.argv[1:]
shim = Path(root_package) / "node_modules/.bin/chvm"
helper = Path(root_package) / "node_modules/chvm-private-mac-lifetime-fixture/dist/chvm-diagnostics-macos-arm64"
preload = Path(__file__).with_name("preload.cjs").resolve()

def checksum(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

assert checksum(helper) == sha

def signature(path):
    subprocess.run(["/usr/bin/codesign", "--verify", "--strict", path], check=True, timeout=5)

def reader(home):
    return subprocess.check_output([helper, "read-v1", home], env={}, timeout=3)

def exited(pid):
    try:
        os.kill(pid, 0)  # Probe only; never send a signal to a reused PID.
    except ProcessLookupError:
        return
    raise AssertionError("native completion child was not yet reaped")

def expected_join(events, child_result):
    assert len(events) == 2 and events[0]["type"] == "start"
    assert events[1] == {"type": "close", **child_result}, events
    exited(events[0]["pid"])

signature(helper)
with tempfile.TemporaryDirectory(prefix="chvm-private-release-lifetime.", dir=Path.home().resolve()) as path:
    root = Path(path)
    home = root / "home"
    home.mkdir(mode=0o700)
    cache = home / "available.mac_arm.json"
    manifest = '[{"version":"138.0.7204.0","channel":"Stable","chromium_main_branch_position":1465706}]'
    cache.write_text(manifest)
    store = home / "command-diagnostics-macos-v1"
    os.chmod(cache, 0o600)

    def run(label, fail=False, enabled=False, stall=False):
        receipt = root / (label + ".jsonl")
        env = {"PATH": os.environ["PATH"], "NO_COLOR": "1", "CI": "1",
               "NODE_OPTIONS": "--require=" + json.dumps(str(preload)),
               "CHVM_HOME": str(home), "CHVM_DISABLE_UPDATE_CHECK": "1", "CHVM_ERROR_REPORTING": "0",
               "FIXTURE_RECEIPT": str(receipt), "FIXTURE_STALL": str(int(stall))}
        if enabled:
            env["CHVM_PRIVATE_MAC_LIFETIME_FIXTURE"] = "1"
        p = subprocess.run([shim, "update", *(["--force"] if fail else [])],
                           stdin=subprocess.DEVNULL, capture_output=True, env=env, timeout=6)
        assert cache.read_text() == manifest
        events = [json.loads(line) for line in receipt.read_text().splitlines()] if receipt.exists() else []
        assert all(e["type"] != "network" for e in events)
        return (p.returncode, p.stdout, p.stderr), events

    success, trace = run("default-ok")
    failure, other = run("default-failed", fail=True)
    assert (success[0], failure[0]) == (0, 1)
    assert b"Using cached list" in success[1] and b"HTTP 503" in failure[2]
    assert trace == other == [] and not store.exists()

    for label, fails, baseline in [("warm", False, success), ("failed", True, failure)]:
        result, trace = run(label, fail=fails, enabled=True)
        assert result == baseline
        expected_join(trace, {"status": 0, "signal": None})
    rows = reader(home)
    assert Counter(rows.splitlines(keepends=True)) == Counter(
        [b"1\tupdate\tok\t0\n", b"1\tupdate\tcommand-failed\t0\n"])

    result, trace = run("live-parent-deadline", fail=True, enabled=True, stall=True)
    assert result == failure
    expected_join(trace, {"status": None, "signal": "SIGKILL"})
    assert reader(home) == rows

    # Verify the alarm in this exact installed binary without the private
    # bridge's 45 ms timer. Leave the finite input and lifetime fd both open.
    watchdog = """
    const {spawn} = require('node:child_process');
    const child = spawn(process.argv[1], ['write-lifetime-v2', process.argv[2]], {
      cwd: '/', env: {}, stdio: ['pipe', 'pipe', 'ignore', 'pipe'],
    });
    child.once('close', (status, signal) => {
      child.stdin.destroy();
      child.stdio[3].destroy();
      process.stdout.write(JSON.stringify({pid: child.pid, status, signal}));
    });
    """
    actual = json.loads(subprocess.check_output(
        ["node", "-e", watchdog, helper, home], timeout=4, env={"PATH": os.environ["PATH"]}))
    assert actual["status"] is None and actual["signal"] == "SIGALRM"
    exited(actual["pid"])
    invalid = subprocess.run([helper, "write-lifetime-v2", home],
                             input=b"1\\tupdate\\tok\\t100\\n", capture_output=True, timeout=3, env={})
    assert invalid.returncode == 2 and invalid.stdout == invalid.stderr == b""
    assert reader(home) == rows

    # An independently valid signature on the wrong helper must not pass
    # exact-package preflight or get spawned.
    signature(wrong)
    assert checksum(Path(wrong)) != sha
    probe = Path(root_package) / "signed-enabled-fixture"
    helper.rename(probe)
    try:
        import shutil
        shutil.copy2(wrong, helper)
        signature(helper)
        result, trace = run("wrong-signed-helper", enabled=True)
        assert result == success and trace == [] and reader(home) == rows
    finally:
        helper.unlink(missing_ok=True)
        probe.rename(helper)
    assert checksum(helper) == sha
    signature(helper)
    assert reader(home) == rows
    print("PASS: exact signed installed update; opt-out, success/failure, bounded join, differently signed refusal.")
