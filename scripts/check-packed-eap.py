"""Exercise the installed Apple Silicon menu without starting a browser."""
import errno
import json
import os
import pty
import select
import subprocess
import sys
import termios
import time

cli = sys.argv[1]
env = {k: v for k, v in os.environ.items() if k != 'CHVM_APPLE_SILICON_PREVIEW'}
env['TERM'] = 'xterm-256color'


def available(overrides=None):
    output = subprocess.check_output(
        [cli, 'ls', '--json'], env={**env, **(overrides or {})}, timeout=10)
    return json.loads(output)['available']


def choose(keys, expected_status=0):
    master, terminal = pty.openpty()
    original = termios.tcgetattr(master)
    process = subprocess.Popen(
        [cli, 'eap'], env=env, stdin=terminal, stdout=terminal, stderr=terminal)
    end = time.monotonic() + 10
    output = b''
    sent = False
    try:
        while time.monotonic() < end:
            if not select.select([master], [], [], 0.1)[0]:
                if process.poll() is not None:
                    break
                continue
            if time.monotonic() >= end:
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
            if not sent and b'Space: toggle' in output:
                os.write(master, keys)
                sent = True
        assert sent and process.wait(timeout=2) == expected_status, output
        assert termios.tcgetattr(master) == original, output
        assert b"\x1b[?25h\x1b[?1049l" in output, output
        return output
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
        os.close(terminal)
        os.close(master)


assert available() == [], 'Preview must default off on a clean release installation'
assert b'Use an interactive terminal' in subprocess.check_output([cli, 'eap'], env=env, timeout=10)
assert available() == [], 'Noninteractive menu must not change settings'
assert b'> [ ] Historical Chromium' in choose(b'\r')
assert available() == [], 'Enter without Space must not change the choice'
assert b'No changes saved.' in choose(b' \x1b')
assert available() == [], 'Esc must discard pending toggles'
assert b'No changes saved.' in choose(b' \x03', expected_status=130)
assert available() == [], 'Ctrl-C must discard pending toggles'
assert b'Apple Silicon: On.' in choose(b' \r')
rows = available()
assert len(rows) == 110 and any(row['version'] == '50.0.2661.0' for row in rows)
assert available({'CHVM_APPLE_SILICON_PREVIEW': '0'}) == []
assert b'> [x] Historical Chromium' in choose(b'\r')
assert len(available()) == 110
assert b'Apple Silicon: Off.' in choose(b' \r')
assert available() == []
assert len(available({'CHVM_APPLE_SILICON_PREVIEW': '1'})) == 110
# Leave the saved preference on so the caller can test ordinary install/open dispatch.
assert b'Apple Silicon: On.' in choose(b' \r')
assert len(available()) == 110
print('Packed keyboard checklist toggled with Space, saved with Enter, and restored the terminal after cancellation.')
