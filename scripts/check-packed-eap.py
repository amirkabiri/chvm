"""Exercise the installed Apple Silicon menu without starting a browser."""
import errno
import json
import os
import pty
import select
import subprocess
import sys
import time

cli = sys.argv[1]
env = {k: v for k, v in os.environ.items() if k != 'CHVM_APPLE_SILICON_PREVIEW'}


def available(overrides=None):
    output = subprocess.check_output(
        [cli, 'ls', '--json'], env={**env, **(overrides or {})}, timeout=10)
    return json.loads(output)['available']


def choose(answer):
    master, terminal = pty.openpty()
    process = subprocess.Popen(
        [cli, 'eap'], env=env, stdin=terminal, stdout=terminal, stderr=terminal)
    os.close(terminal)
    end = time.monotonic() + 10
    output = b''
    sent = False
    try:
        while time.monotonic() < end:
            if not select.select([master], [], [], max(0, end - time.monotonic()))[0]:
                break
            try:
                chunk = os.read(master, 4096)
            except OSError as error:
                if error.errno == errno.EIO:
                    break
                raise
            if not chunk:
                break
            output += chunk
            if not sent and b'press Enter to exit:' in output:
                os.write(master, answer + b'\n')
                sent = True
        assert sent and process.wait(timeout=2) == 0, output
        return output
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
        os.close(master)


assert available() == [], 'Preview must default off on a clean release installation'
assert b'Use an interactive terminal' in subprocess.check_output([cli, 'eap'], env=env, timeout=10)
assert available() == [], 'Noninteractive menu must not change settings'
assert b'[Off]' in choose(b''), 'Enter must leave the setting off'
assert available() == []
assert b'Apple Silicon: On.' in choose(b'1')
rows = available()
assert len(rows) == 110 and any(row['version'] == '50.0.2661.0' for row in rows)
assert available({'CHVM_APPLE_SILICON_PREVIEW': '0'}) == []
assert b'[On]' in choose(b'')
assert len(available()) == 110
assert b'Apple Silicon: Off.' in choose(b'1')
assert available() == []
assert len(available({'CHVM_APPLE_SILICON_PREVIEW': '1'})) == 110
# Leave the saved preference on so the caller can test ordinary install/open dispatch.
assert b'Apple Silicon: On.' in choose(b'1')
assert len(available()) == 110
print('Packed Early Access menu persisted on/off choices across processes, respected overrides, and canceled safely.')
