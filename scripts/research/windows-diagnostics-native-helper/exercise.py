"""Offline stock-Windows proof against the actual research helper entry."""
import os
from pathlib import Path
import queue
import re
import subprocess
import sys
import threading
import time

EXE = sys.argv[1]
MAGIC = b"CH\x01"
READ = MAGIC + b"\x01" + bytes(6)
OK, MALFORMED, STALLED, BUSY, REFUSED = range(5)
SIZE = 45
ROW_SIZE = 5

def sealed_reply(data, expected, rows=b""):
    assert len(data) == SIZE and data[:3] == MAGIC, "native reply size/magic"
    assert data[3] == expected and data[4] == len(rows)//ROW_SIZE, ("native status/count", data[3:5])
    assert data[5:5+len(rows)] == rows and not any(data[5+len(rows):]), "row layout and zero tail"

def packet(row):
    assert len(row) == ROW_SIZE
    return MAGIC + b"\x02" + row + b"\0"

def entry(name, supplied, expected=OK, rows=b""):
    result = subprocess.run([EXE, "--ipc", name], input=supplied,
                            capture_output=True, check=False, timeout=3)
    assert result.returncode == 0 and not result.stderr, "bounded normal result"
    sealed_reply(result.stdout, expected, rows)

def hold_stdin(name, supplied, expected):
    started = time.monotonic()
    with subprocess.Popen([EXE, "--ipc", name], stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE) as child:
        try:
            child.stdin.write(supplied)
            child.stdin.flush()
            assert child.wait(timeout=2.2) == 0, "native input path must exit without EOF"
            assert time.monotonic() - started < 2.2
            sealed_reply(child.stdout.read(), expected)
            assert not child.stderr.read()
        finally:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=3)

def output_watchdog(name):
    rd, wr = os.pipe()
    filled = 0
    try:
        # Make a true full pipe, not simply an unread small reply.
        os.set_blocking(wr, False)
        for piece in (bytes(1024), b"x"):
            while filled <= 1024*1024:
                try:
                    n = os.write(wr, piece)
                except BlockingIOError:
                    break
                assert n > 0, "fill attempt must show progress or EAGAIN"
                filled += n
        assert 0 < filled <= 1024*1024, "nonblocking fill stayed bounded"
        os.set_blocking(wr, True)
        started = time.monotonic()
        with subprocess.Popen([EXE, "--ipc", name], stdin=subprocess.PIPE,
                              stdout=wr, stderr=subprocess.PIPE) as child:
            try:
                child.stdin.write(b"x")
                child.stdin.close()
                assert child.wait(timeout=2.8) == 124, "full stdout must hit the native wall deadline"
                assert time.monotonic() - started < 2.8
                assert not child.stderr.read()
            finally:
                if child.poll() is None:
                    child.kill()
                    child.wait(timeout=3)
    finally:
        os.close(wr)
        os.close(rd)

def readiness(process):
    messages = queue.Queue()
    thread = threading.Thread(target=lambda: messages.put(process.stdout.readline()), daemon=True)
    thread.start()
    assert messages.get(timeout=3) == b"ready\r\n", "fixture writer acknowledges flushed partial row"

def test(name):
    no_pipe = subprocess.run([EXE, "--ipc", name], stdin=subprocess.DEVNULL,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=3)
    assert no_pipe.returncode == 2 and not no_pipe.stdout and not no_pipe.stderr
    entry(name, READ)
    unknown = "chvm-diag-" + ("0" * 32 if name[-32:] != "0" * 32 else "1" * 32)
    entry(unknown, READ, REFUSED)
    seed = bytes((1,0,100,0,0))
    bad_cases = (b"", READ[:-1], READ+b"x", b"X"*65536,
                 packet(bytes((8,0,0,0,0))), packet(bytes((1,0,0,0,1))),
                 packet(bytes((2,1,0xB9,0x0B,1))), packet(bytes((1,1,0,0,0))),
                 READ[:4]+b"\x01"+bytes(5))
    for bad in bad_cases:
        entry(name, bad, MALFORMED)
    hold_stdin(name, packet(seed), STALLED)
    hold_stdin(name, packet(seed)+b"x", MALFORMED)
    output_watchdog(name)
    entry(name, READ)

    expected = b""
    for turn in range(12):
        row = bytes((1,0,turn,0,0)) if turn%2 == 0 else bytes((2,1,turn,0,2))
        entry(name, packet(row))
        expected = (expected+row)[-8*ROW_SIZE:]
        entry(name, READ, rows=expected)

    # Actual store scope: observe the generated fixture only. Do not list any sibling.
    home = Path(os.environ["LOCALAPPDATA"])
    folder = home / name
    assert sorted(child.name for child in folder.iterdir()) == ["lock","slot-a","slot-b"]
    assert (folder/"lock").stat().st_size == 0
    assert all((folder/slot).stat().st_size <= 92 for slot in ("slot-a","slot-b"))

    with subprocess.Popen([EXE, "--fixture-interrupt", name], stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE) as writer:
        try:
            readiness(writer)
            assert writer.poll() is None, "owned test writer should still be alive"
            entry(name, packet(seed), BUSY)
            entry(name, READ, rows=expected)
        finally:
            if writer.poll() is None:
                writer.kill()
                writer.wait(timeout=3)
    entry(name, READ, rows=expected)
    entry(name, packet(seed))
    expected = (expected+seed)[-8*ROW_SIZE:]
    entry(name, READ, rows=expected)

    # Refuse a regular file whose path is now multiply linked, with no mutation.
    slot = folder/"slot-a"
    original = slot.read_bytes()
    alias = folder/"refusal-control"
    os.link(slot, alias)
    try:
        entry(name, READ, REFUSED)
        entry(name, packet(seed), REFUSED)
        assert slot.read_bytes() == original and alias.read_bytes() == original
    finally:
        alias.unlink()
    entry(name, READ, rows=expected)
    assert sorted(child.name for child in folder.iterdir()) == ["lock","slot-a","slot-b"]
    assert all((folder/slot).stat().st_size <= 92 for slot in ("slot-a","slot-b"))

assert sys.platform == "win32" and sys.version_info >= (3, 12), "stock Windows Python >=3.12 for bounded pipe setup"
result = subprocess.run([EXE,"--make-fixture"], capture_output=True, timeout=3)
assert result.returncode == 0 and not result.stderr, "create exactly one fresh protected fixture"
name = result.stdout.decode("ascii").strip()
assert re.fullmatch(r"chvm-diag-[a-f0-9]{32}",name)
try:
    test(name)
finally:
    cleanup = subprocess.run([EXE,"--drop-fixture",name], capture_output=True, timeout=3)
    assert cleanup.returncode == 0 and not cleanup.stdout and not cleanup.stderr, "remove only test fixture by handle"
    assert not (Path(os.environ["LOCALAPPDATA"])/name).exists(), "verify the test fixture is absent"
print("Native entry: exact pipes, bounded malformed/stall handling, full-output watchdog, protected eight-row retention, child-stop/rival recovery, link refusal and cleanup passed.")
