"""Enable only the installed Apple Silicon EAP using a real PTY."""
import errno
import os
import pty
import select
import subprocess
import sys
import termios
import time


def main():
    if 'CHVM_APPLE_SILICON_PREVIEW' in os.environ or 'CHVM_PREVIEW_PYTHON' in os.environ:
        raise SystemExit('Preview and Python overrides must both be unset')
    master, terminal = pty.openpty()
    original = termios.tcgetattr(terminal)
    program = os.path.abspath(sys.argv[1])
    output = bytearray()
    sent = False
    with subprocess.Popen([program, 'eap'], stdin=terminal, stdout=terminal, stderr=terminal,
                          env={**os.environ, 'TERM': 'xterm-256color'}) as child:
        try:
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline and len(output) <= 32768:
                if not select.select([master], [], [], 0.1)[0]:
                    if child.poll() is not None:
                        break
                    continue
                try:
                    part = os.read(master, 4096)
                except OSError as err:
                    if err.errno == errno.EIO:
                        break
                    raise
                if not part:
                    break
                output.extend(part)
                if (not sent and b'> [ ] Historical Chromium on Apple Silicon' in output
                        and b'Space: toggle' in output):
                    os.write(master, b' \r')
                    sent = True
            if not sent:
                raise SystemExit('EAP did not reach the unchecked checkbox prompt')
            try:
                status = child.wait(timeout=2)
            except subprocess.TimeoutExpired:
                raise SystemExit('EAP did not finish within the PTY deadline') from None
            if status != 0:
                raise SystemExit('EAP did not accept Space then Enter in the real terminal')
            if b'Apple Silicon: On.' not in output or b'\x1b[?25h\x1b[?1049l' not in output:
                raise SystemExit('EAP did not confirm saving the choice and restoring the terminal')
            if termios.tcgetattr(terminal) != original:
                raise SystemExit('EAP changed the terminal state')
        finally:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=2)
            os.close(terminal)
            os.close(master)
    print('Actual PTY keypresses selected and saved Apple Silicon Early Access.')


if __name__ == '__main__':
    main()
