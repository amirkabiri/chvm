"""Exact npm shim test; synthetic fixture and completely mocked transport."""
import errno
import fcntl
import json
import math
import os
from pathlib import Path
from collections import Counter
import pty
import re
import select
import shutil
from statistics import median
import subprocess
import sys
import tempfile
import time
import tty

cli, shim, node = map(Path, sys.argv[1:])
preload = Path(__file__).parent / "offline.cjs"

def without_proxy(env):
    return {k: v for k, v in env.items() if k.lower() not in {
        "http_proxy", "https_proxy", "all_proxy", "no_proxy", "node_options",
        "chvm_private_mac_diagnostics_rehearsal",
    }}

def run_cli(path, args, env):
    return subprocess.run([str(path), *args], env=env, stdin=subprocess.DEVNULL,
                          capture_output=True, timeout=5)

def interactive(env, include, send, text_only=False, shim_path=shim):
    master, slave = pty.openpty()
    tty.setraw(slave)
    p = subprocess.Popen([str(shim_path), "feedback"], env=env, stdin=slave, stdout=slave, stderr=slave)
    os.close(slave)
    pending = b""
    try:
        def expect(value):
            nonlocal pending
            deadline = time.monotonic() + 7
            while value not in pending:
                wait = deadline - time.monotonic()
                if wait <= 0 or not select.select([master], [], [], wait)[0]:
                    raise AssertionError("expected interactive prompt did not arrive")
                try:
                    chunk = os.read(master, 4096)
                except OSError as exc:
                    if exc.errno != errno.EIO:
                        raise
                    chunk = b""
                if not chunk or len(pending) > 8192:
                    raise AssertionError("terminal closed before expected prompt")
                pending += chunk
            prefix, pending = pending.split(value, 1)
            return prefix
        expect(b"One-line feedback:")
        os.write(master, b"inert packaged feedback\r")
        if text_only:
            earlier = expect(b"No command history will be attached. Only your feedback text will be sent.")
            assert b"Optional local diagnostics to include:" not in earlier
        else:
            expect(b"Optional local diagnostics to include:")
            expect(b"Type include to add these lines")
            os.write(master, b"include\r" if include else b"\r")
        expect(b"Text to send: ")
        rendered = expect(b"Type send to submit it, or press Enter to cancel:")
        # readline may write cursor controls before its own prompt. Remove only
        # framing after the terminating line break, never bytes inside the preview.
        framed = re.fullmatch(rb"([\s\S]*)\n(?:\x1b\[[0-?]*[ -/]*[@-~])*$", rendered)
        assert framed is not None, "malformed final preview framing"
        preview = framed.group(1).decode("utf-8", "strict")
        os.write(master, b"send\r" if send else b"\r")
        expect(b"Sentry accepted your feedback." if send else b"Feedback canceled.")
        assert p.wait(timeout=3) == 0
        return preview
    finally:
        os.close(master)
        if p.poll() is None:
            p.kill()
            p.wait(timeout=3)

def p95(items):
    return sorted(items)[math.ceil(len(items) * 0.95) - 1]

with tempfile.TemporaryDirectory(prefix="chvm-native-cli-package.", dir=Path.home()) as tmp:
    root = Path(tmp)
    home = root / "home"
    home.mkdir(mode=0o700)
    receipt = root / "receipt"
    initial_timings = root / 'initial-native-timings'
    env = without_proxy(os.environ)
    env.update(CHVM_HOME=str(home), CI="true", CHVM_ERROR_REPORTING="0", NO_COLOR="1",
               CHVM_FIXTURE_RECEIPT=str(receipt), NODE_OPTIONS="--require=" + str(preload))
    env['CHVM_FIXTURE_HELPER_TIMES'] = str(initial_timings)
    (home / "available.mac_arm.json").write_text('[{"version":"138.0.7204.185","chromium_main_branch_position":1465706,"channel":"Stable"}]')
    # Exact same installed binary and helper, but no opt-in. Commands keep
    # their outputs, and not even the helper process is allowed to start.
    off_timings = root / "default-off-timings"
    off_env = {**env, "CHVM_FIXTURE_DENY_HELPER": "1", "CHVM_FIXTURE_HELPER_TIMES": str(off_timings)}
    off_update = run_cli(shim, ["update"], off_env)
    off_open = run_cli(shim, ["open", "fixture-private-selector"], off_env)
    for not_enabled in (None, "0", "true"):
        explicit = {**off_env}
        if not_enabled is not None:
            explicit["CHVM_PRIVATE_MAC_DIAGNOSTICS_REHEARSAL"] = not_enabled
        assert interactive(explicit, include=False, send=False, text_only=True) == "inert packaged feedback"
        assert not receipt.exists() and not off_timings.exists()
    assert not (home / "command-diagnostics-macos-v1").exists()
    env["CHVM_PRIVATE_MAC_DIAGNOSTICS_REHEARSAL"] = "1"
    update = run_cli(shim, ["update"], env)
    assert update.returncode == 0 and b"Using cached list" in update.stdout
    failed = run_cli(shim, ["open", "fixture-private-selector"], env)
    assert failed.returncode == 1 and b"Error:" in failed.stderr
    assert (update.returncode, update.stdout, update.stderr) == (off_update.returncode, off_update.stdout, off_update.stderr)
    assert (failed.returncode, failed.stdout, failed.stderr) == (off_open.returncode, off_open.stdout, off_open.stderr)
    print("Installed private package defaults to text-only and changes no primary command output.", flush=True)
    def read_receipt(expected_preview):
        rows = receipt.read_text().strip().splitlines()
        assert len(rows) == 3
        header, item, payload = map(json.loads, rows)
        assert item == {"type": "feedback"} and header["event_id"] == payload["event_id"]
        feedback = payload["contexts"]["feedback"]
        assert feedback == {"message": expected_preview, "source": "custom"}
        receipt.unlink()
        return feedback["message"]

    if env.get("CHVM_FIXTURE_DENY_HELPER") == "1":
        canceled = interactive(env, include=False, send=False, text_only=True)
        assert canceled == "inert packaged feedback" and not receipt.exists()
        omitted = interactive(env, include=False, send=True, text_only=True)
        assert omitted == "inert packaged feedback"
        read_receipt(omitted)
        assert not initial_timings.exists(), "older host tried to invoke incompatible helper"
        assert not (home / "command-diagnostics-macos-v1").exists()
        print("Installed macOS 15 shim ran update/open and text-only feedback with zero helper calls.")
        sys.exit(0)

    canceled = interactive(env, include=True, send=False)
    assert not receipt.exists()
    omitted = interactive(env, include=False, send=True)
    assert omitted == "inert packaged feedback"
    read_receipt(omitted)
    included = interactive(env, include=True, send=True)
    content = read_receipt(included)
    assert canceled == included, "preview changed despite the same two unchanged rows"
    pattern = (r"inert packaged feedback\n\nRecent chvm command diagnostics \(newest first\):\n"
               r"- open \| command-failed \| [0-9]+ ms\n- update \| ok \| [0-9]+ ms")
    if not re.fullmatch(pattern, content):
        known_rows = [line for line in content.splitlines()
                      if re.fullmatch(r"- (?:open|update) \| (?:command-failed|ok) \| [0-9]+ ms", line)]
        print(json.dumps({"initialNativeCalls": [json.loads(line) for line in initial_timings.read_text().splitlines()],
                          "approvedLiteralRows": known_rows}), flush=True)
        raise AssertionError("installed feedback did not contain both expected fixture rows")
    print(json.dumps({"initialNativeCalls": [json.loads(line) for line in initial_timings.read_text().splitlines()]}))
    assert "fixture-private-selector" not in content and str(home) not in content

    # Two known controls for the exact same installed helper. Its existing
    # exit 4 does not distinguish these causes on a real unexpected refusal.
    def expect_storage_refusal(label, target_home):
        timing = root / ("known-" + label)
        result = run_cli(shim, ["open", "fixture-private-selector"], {
            **env, "CHVM_HOME": str(target_home), "CHVM_FIXTURE_HELPER_TIMES": str(timing)
        })
        assert (result.returncode, result.stdout, result.stderr) == (
            failed.returncode, failed.stdout, failed.stderr
        )
        sample, = map(json.loads, timing.read_text().splitlines())
        assert (sample["category"], sample["operation"], sample["status"],
                sample["code"], sample["signal"], sample["deadlineMs"]) == (
                    "storage-or-lock-refused", "write-v1", 4, None, None, 45,
                )
        print(json.dumps({"knownControl": label, "category": sample["category"],
                          "durationMs": round(sample["durationMs"], 3)}), flush=True)

    store_before = home / "command-diagnostics-macos-v1"
    def known_history(directory):
        return {p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in directory.glob("slot-*")}

    before = known_history(store_before)
    assert len(before) == 2
    with (store_before / "lock").open("r+b") as held:
        fcntl.flock(held.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        expect_storage_refusal("heldLock", home)
    assert known_history(store_before) == before

    unsafe_home = root / "unsafe-store-home"
    unsafe_home.mkdir(mode=0o700)
    catalog = "available.mac_arm.json"
    shutil.copy2(home / catalog, unsafe_home / catalog)
    redirected = unsafe_home / "command-diagnostics-macos-v1"
    redirected.symlink_to(store_before, target_is_directory=True)
    expect_storage_refusal("symlinkStore", unsafe_home)
    assert redirected.is_symlink() and known_history(store_before) == before

    def stall_summary(path, expected_op, normal_deadline_ms):
        samples = [json.loads(line) for line in path.read_text().splitlines()]
        assert len(samples) == 1, "expected only one stalled helper call"
        sample = samples[0]
        assert sample["operation"] == expected_op
        assert sample["category"] == "deadline-killed"
        assert sample["status"] is None and sample["code"] == "ETIMEDOUT"
        assert sample["signal"] == "SIGKILL"
        assert sample["deadlineMs"] == normal_deadline_ms
        # Verify real termination well before the fixture's two-second sleep.
        # The loose ceiling avoids mistaking scheduled runner jitter for a regression.
        assert normal_deadline_ms - 5 <= sample["durationMs"] < 1000
        return sample

    write_samples = root / "stalled-write"
    write_env = {**env, "CHVM_FIXTURE_HELPER_TIMES": str(write_samples),
                 "CHVM_FIXTURE_STALL_HELPER": "write-v1"}
    stalled_open = run_cli(shim, ["open", "fixture-private-selector"], write_env)
    assert (stalled_open.returncode, stalled_open.stdout, stalled_open.stderr) == (
        failed.returncode, failed.stdout, failed.stderr)
    assert not receipt.exists()

    read_samples = root / "stalled-read"
    read_env = {**env, "CHVM_FIXTURE_HELPER_TIMES": str(read_samples),
                "CHVM_FIXTURE_STALL_HELPER": "read-v1"}
    fallback = interactive(read_env, include=False, send=True, text_only=True)
    assert fallback == "inert packaged feedback"
    read_receipt(fallback)
    print(json.dumps({"stalledWrite": stall_summary(write_samples, "write-v1", 45),
                      "stalledRead": stall_summary(read_samples, "read-v1", 125)}), flush=True)

    # Use the actual npm shim for the enabled case and mirror its layout
    # with the exact CLI bytes but no helper for the comparison. Copying
    # cli.cjs alone and invoking Node directly does not time the npm entry point.
    assert shim.is_symlink() and shim.resolve() == cli.resolve()
    installed_modules = shim.parent.parent
    shim_target = Path(os.readlink(shim))
    assert not shim_target.is_absolute()
    baseline_modules = root / "baseline" / "node_modules"
    baseline_cli = baseline_modules / cli.relative_to(installed_modules)
    baseline_cli.parent.mkdir(mode=0o700, parents=True)
    shutil.copy2(cli, baseline_cli)
    assert not baseline_cli.with_name("chvm-diagnostics-macos-arm64").exists()
    baseline_shim = baseline_modules / shim.relative_to(installed_modules)
    baseline_shim.parent.mkdir(mode=0o700)
    baseline_shim.symlink_to(shim_target)
    assert baseline_shim.resolve() == baseline_cli.resolve()
    no_helper_times = root / "no-helper-timings"
    no_helper_env = {**env, "CHVM_FIXTURE_DENY_HELPER": "1", "CHVM_FIXTURE_HELPER_TIMES": str(no_helper_times)}
    assert interactive(no_helper_env, include=False, send=True, text_only=True,
                       shim_path=baseline_shim) == "inert packaged feedback"
    read_receipt("inert packaged feedback")
    assert not no_helper_times.exists()
    print("Explicit opt-in with no installed helper remains text-only.", flush=True)
    if os.environ.get("CHVM_FIXTURE_PHASE_ONLY") == "1":
        print("Installed package verified private storage refusals and exact offline feedback.", flush=True)
        sys.exit(0)
    # Keep the installed shim, signed bytes and production spawn options.
    # The test preload substitutes an equally sized invalid row for the
    # matched no-write sample. Alternate order to avoid favoring either side.
    first_ms, rejected_ms, deltas = [], [], []
    for index in range(20):
        fresh_home = root / f"fresh-{index}"
        fresh_home.mkdir(mode=0o700)
        fresh_slots = fresh_home / "command-diagnostics-macos-v1"
        pair = {}
        for status in ([2, 0] if index % 2 else [0, 2]):
            timing = root / f"fresh-timing-{index}-{status}"
            fresh_env = {**env, "CHVM_HOME": str(fresh_home),
                         "CHVM_FIXTURE_HELPER_TIMES": str(timing),
                         "CHVM_FIXTURE_REJECT_WRITE": "1" if status == 2 else "0"}
            result = run_cli(shim, ["open", "fixture-private-selector"], fresh_env)
            assert (result.returncode, result.stdout, result.stderr) == (
                failed.returncode, failed.stdout, failed.stderr)
            samples = [json.loads(line) for line in timing.read_text().splitlines()]
            assert len(samples) == 1
            sample = samples[0]
            expected_category = "input-or-host-refused" if status == 2 else "accepted"
            if (sample["operation"], sample["status"], sample["category"]) != (
                "write-v1", status, expected_category
            ):
                print(json.dumps({"freshWriteUnexpected": sample}), flush=True)
                raise AssertionError("fresh diagnostic write did not have the expected status")
            pair[status] = sample["durationMs"]
            if status == 2 and index % 2:
                assert not fresh_slots.exists(), "rejected first write created a store"
        assert len(list(fresh_slots.glob("slot-*"))) == 1, "expected exactly one committed write"
        first_ms.append(pair[0])
        rejected_ms.append(pair[2])
        deltas.append(pair[0] - pair[2])
    print(json.dumps({"freshNativeSampleCount": len(first_ms),
                      "freshNativeP50Ms": round(median(first_ms), 2),
                      "freshNativeP95Ms": round(p95(first_ms), 2),
                      "freshRejectedP95Ms": round(p95(rejected_ms), 2),
                      "freshPairedDeltaP95Ms": round(p95(deltas), 2)}), flush=True)

    # Fill the production 16-slot ring using normal commands before measuring.
    # Keep these warmup calls out of the installed-shim timing records.
    for _ in range(16):
        result = run_cli(shim, ["open", "fixture-private-selector"], env)
        assert (result.returncode, result.stdout, result.stderr) == (
            failed.returncode, failed.stdout, failed.stderr)
    slots = list((home / "command-diagnostics-macos-v1").glob("slot-*"))
    assert len(slots) == 16 and all(slot.is_file() for slot in slots), "fixture ring not full"
    timings = root / 'helper-timings'
    env['CHVM_FIXTURE_HELPER_TIMES'] = str(timings)
    enabled, disabled = [], []
    by_order = {"helperFirst": [], "helperSecond": []}
    expected = (failed.returncode, failed.stdout, failed.stderr)
    for index in range(42):
        pair = {}
        helper_first = index % 2 != 0
        for path in ([shim, baseline_shim] if helper_first else [baseline_shim, shim]):
            start = time.monotonic_ns()
            result = run_cli(path, ["open", "fixture-private-selector"], env)
            pair[path] = (time.monotonic_ns() - start) / 1_000_000
            assert (result.returncode, result.stdout, result.stderr) == expected
        if index >= 2:
            enabled.append(pair[shim])
            disabled.append(pair[baseline_shim])
            by_order["helperFirst" if helper_first else "helperSecond"].append(
                pair[shim] - pair[baseline_shim])
    print("Installed npm shim verified cached update, failed open, cancel and exact feedback payload offline.")
    samples = [json.loads(line) for line in timings.read_text().splitlines()]
    assert len(samples) == 42, "missing or extra native calls"
    recorded = [r for r in samples if r["category"] == "accepted"]
    failure_groups = Counter(r["category"] for r in samples if r["category"] != "accepted")
    if failure_groups:
        print(json.dumps({"fullRingWriteFailures": dict(sorted(failure_groups.items())),
                          "maxFailureMs": round(max(r["durationMs"] for r in samples
                                                   if r["category"] != "accepted"), 3)}), flush=True)
    assert recorded, "native helper never succeeded"
    print(json.dumps({"nativeCalls": len(samples), "nativeAccepted": len(recorded),
          "fullRingNativeSampleCount": len(samples[2:]),
          "fullRingNativeP50Ms": round(median([r["durationMs"] for r in samples[2:]]), 2),
          "fullRingNativeP95Ms": round(p95([r["durationMs"] for r in samples[2:]]), 2)}), flush=True)
    assert len(recorded) == len(samples), "a native write was not accepted; see fixed failure categories"
    assert all(len(rows) == 20 for rows in by_order.values())
    print(json.dumps({"shimPairs": len(enabled), "withHelperP95Ms": round(p95(enabled), 2),
          "withoutHelperP95Ms": round(p95(disabled), 2),
          "pairedDeltaP50Ms": round(median([a-b for a,b in zip(enabled,disabled)]), 2),
          "pairedDeltaP95Ms": round(p95([a-b for a,b in zip(enabled,disabled)]), 2),
          "pairedDeltaP95MsByOrder": {name: round(p95(rows), 2)
                                       for name, rows in by_order.items()}}))

    # Profile one binary with the same argv and stdin byte count. The invalid
    # row returns before filesystem work; the valid row takes the full path.
    # This is a matched comparison, not an exact accounting of CPU time.
    helper = cli.with_name("chvm-diagnostics-macos-arm64")
    assert helper.is_file() and not helper.is_symlink()
    valid = b"1\topen\tcommand-failed\t100\n"
    invalid = b"9" + valid[1:]
    groups = {state: {"accepted": [], "rejected": [], "paired": []}
              for state in ("fresh", "fullRing")}
    for index in range(32):
        fresh_home = root / f"direct-pair-{index}"
        fresh_home.mkdir(mode=0o700)
        stores = [("fresh", fresh_home), ("fullRing", home)]
        if index % 2:
            stores.reverse()
        for state, store in stores:
            pair = {}
            order = [(0, valid), (2, invalid)]
            if (index // 2 + (state == "fullRing")) % 2:
                order.reverse()
            for status, record in order:
                start = time.monotonic_ns()
                result = subprocess.run([str(helper), "write-v1", str(store)], env={},
                                        input=record, capture_output=True, timeout=1)
                pair[status] = (time.monotonic_ns() - start) / 1_000_000
                assert (result.returncode, result.stdout, result.stderr) == (status, b"", b"")
                if state == "fresh" and status == 2 and order[0][0] == 2:
                    assert not (store / "command-diagnostics-macos-v1").exists()
            if index >= 2:
                groups[state]["accepted"].append(pair[0])
                groups[state]["rejected"].append(pair[2])
                groups[state]["paired"].append(pair[0] - pair[2])
    print(json.dumps({"directHelperPairsByStore": {
        state: {name: {"count": len(rows), "p50Ms": round(median(rows), 2),
                       "p95Ms": round(p95(rows), 2)} for name, rows in data.items()}
        for state, data in groups.items()}}))
