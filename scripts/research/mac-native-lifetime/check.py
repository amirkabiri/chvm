"""Stock macOS native APFS fixture; no browser or customer data."""
from collections import Counter
import json
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
import tempfile
import time

CONTROL, FIXTURE = map(Path, sys.argv[1:3])
PARENT = Path(__file__).with_name("parent.cjs").resolve()
SEED = b"1\tupdate\tok\t200\n"
CANDIDATE = b"1\tupdate\tcommand-failed\t500\n"
SUCCESSOR = b"1\tupdate\tok\t700\n"

def control(op, home, data=None):
    return subprocess.run([CONTROL, op, home], input=data, capture_output=True,
                          check=True, timeout=5, env={}).stdout

def line(process):
    assert select.select([process.stdout], [], [], 7)[0], "fixture marker timed out"
    data = process.stdout.readline(512)
    assert data.endswith(b"\n"), "fixture ended without a marker"
    return data

def live(pid):
    status = subprocess.run(["/bin/ps", "-p", str(pid), "-o", "stat="],
                            capture_output=True, text=True, timeout=2)
    state = status.stdout.strip()
    return status.returncode == 0 and bool(state) and not state.startswith("Z")

def wait_for_exit(pid):
    deadline = time.monotonic() + 5
    while live(pid) and time.monotonic() < deadline:
        time.sleep(0.025)
    assert not live(pid), "helper remained live after cancellation or watchdog"

def run(root, phase, parent_dies):
    home = root / f"{phase}-{parent_dies}"
    home.mkdir(mode=0o700)
    store = home / "command-diagnostics-macos-v1"
    assert control("write-v1", home, SEED) == b""
    assert control("read-v1", home) == SEED
    gate_in, gate_out = os.pipe()
    with subprocess.Popen(["node", PARENT, FIXTURE, home, phase, str(gate_in)],
                          cwd=root, pass_fds=(gate_in,), stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, bufsize=0, stdin=subprocess.DEVNULL,
                          env={"PATH": os.environ["PATH"]}) as parent:
        os.close(gate_in)
        try:
            pid = json.loads(line(parent))["pid"]
            assert type(pid) is int and pid > 1
            if phase != "plain":
                assert line(parent) == b"gate\n"
                assert live(pid)
            if parent_dies:
                parent.terminate()
                assert parent.wait(timeout=2) == -signal.SIGTERM
                if phase == "blocked":
                    # Gate writer stays open; the read cannot return merely
                    # because the Node parent's separate lifetime socket closed.
                    time.sleep(0.15)
                    assert live(pid), "native read did not remain blocked"
                wait_for_exit(pid)
            else:
                expected = ({"status": None, "signal": "SIGALRM"} if phase == "blocked"
                            else {"status": 0, "signal": None})
                assert json.loads(line(parent)) == expected
                assert parent.wait(timeout=2) == 0
                assert not live(pid)
            assert (parent.stderr.read() or b"") == b""
        finally:
            os.close(gate_out)
            if parent.poll() is None:
                parent.terminate()
                parent.wait(timeout=2)
    committed = phase in {"post", "plain"}
    rows = [SEED, CANDIDATE] if committed else [SEED]
    assert Counter(control("read-v1", home).splitlines(keepends=True)) == Counter(rows)
    pending = store / "next.pending"
    if phase == "blocked":
        # The watchdog leaves an invisible, complete staged row. The next
        # locked writer clears it, not readers, and does not commit it.
        assert pending.read_bytes() == CANDIDATE
    else:
        assert not pending.exists()
    assert control("write-v1", home, SUCCESSOR) == b""
    assert not pending.exists()
    assert Counter(control("read-v1", home).splitlines(keepends=True)) == Counter(rows + [SUCCESSOR])
    print(json.dumps({"phase": phase, "parentDied": parent_dies,
                      "newRows": int(committed), "recovered": True}), flush=True)

with tempfile.TemporaryDirectory(prefix="chvm-native-lifetime.", dir=Path.home().resolve()) as directory:
    root = Path(directory)
    for phase, parent_dies in [("plain", False), ("pre", True), ("post", True),
                               ("blocked", False), ("blocked", True)]:
        run(root, phase, parent_dies)
