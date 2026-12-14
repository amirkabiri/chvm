"""Run one current Google Chrome SKU with default sandbox and offline X11."""
import http.server
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import tempfile
import threading
import time

CHROME = Path('/opt/google/chrome/chrome')
LAUNCHER = CHROME.with_name('google-chrome')
IMAGE = CHROME.stat()
HOST = '127.0.0.1'
UID = os.getuid()
GETS, POSTS = [], []
NONCE = 'chvm-current-' + secrets.token_hex(10)
DATA = ('<!doctype html><meta charset="UTF-8"><title>' + NONCE + '</title>'
        '<div id="probe" style="width:137px;height:18px;background:#066">local</div>'
        '<script>requestAnimationFrame(function(){requestAnimationFrame(function(){'
        'fetch("/' + NONCE + '/paint",{method:"POST",body:String('
        'document.getElementById("probe").getBoundingClientRect().width)});'
        '});});</script>').encode('ascii')
PID = None
BIRTH = None


def stat(pid):
    data = (Path('/proc') / str(pid) / 'stat').read_text()
    cols = data[data.rindex(') ') + 2:].split()
    return int(cols[1]), int(cols[19])


def status(pid):
    raw = (Path('/proc') / str(pid) / 'status').read_text()
    return {k: v.strip() for k, v in (line.split(':', 1)
            for line in raw.splitlines() if ':' in line)}


def exact_descendant(pid):
    try:
        proc = Path('/proc') / str(pid)
        target = (proc / 'exe').stat()
        if (proc.stat().st_uid != UID or (proc / 'exe').resolve(strict=True) != CHROME
                or (target.st_dev, target.st_ino) != (IMAGE.st_dev, IMAGE.st_ino)):
            return None
        lineage = []
        node = pid
        for _ in range(12):
            pp, born = stat(node)
            lineage.append((node, pp, born))
            if node == PID:
                if born != BIRTH:
                    return None
                if all(stat(p) == (pa, b) for p, pa, b in lineage):
                    return lineage[0][2]
                return None
            if pp <= 1 or pp == node:
                return None
            node = pp
    except (OSError, ValueError, IndexError):
        return None
    return None


def browser_processes():
    for name in os.listdir('/proc'):
        if not name.isdigit():
            continue
        pid = int(name)
        born = exact_descendant(pid)
        if born is not None:
            yield pid, born


def owns_live_socket(address, target):
    if address[0] != HOST:
        return False
    local = '0100007F:{:04X}'.format(address[1])
    remote = '0100007F:{:04X}'.format(target)
    sockets = []
    for row in Path('/proc/net/tcp').read_text().splitlines()[1:]:
        cols = row.split()
        if (cols[1:4] == [local, remote, '01'] and int(cols[7]) == UID
                and int(cols[9]) > 0):
            sockets.append('socket:[' + cols[9] + ']')
    if len(sockets) != 1:
        return False
    for pid, born in browser_processes():
        try:
            for fd in (Path('/proc') / str(pid) / 'fd').iterdir():
                try:
                    if os.readlink(str(fd)) == sockets[0] and exact_descendant(pid) == born:
                        return True
                except OSError:
                    continue
        except OSError:
            continue
    return False


class Fixture(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def accepted(self):
        # Browser sockets are checked at request admission against the exact
        # installed browser image and a live parent/PID-birth chain.
        return (owns_live_socket(self.client_address, self.server.server_port)
                and 'Chrome/159.0.0.0' in self.headers.get('User-Agent', ''))

    def do_GET(self):
        if self.path != '/' + NONCE or not self.accepted():
            self.send_error(404)
            return
        GETS.append(True)
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=UTF-8')
        self.end_headers()
        self.wfile.write(DATA)

    def do_POST(self):
        if (self.path != '/' + NONCE + '/paint' or not self.accepted()
                or self.headers.get('Content-Length') != '3' or self.rfile.read(3) != b'137'):
            self.send_error(404)
            return
        POSTS.append(True)
        self.send_response(204)
        self.end_headers()


def render_sandbox(main_filters):
    for pid, born in browser_processes():
        if pid == PID:
            continue
        try:
            # Chromium can replace NUL-delimited argv with a joined process title.
            argv = (Path('/proc') / str(pid) / 'cmdline').read_bytes()
            roles = [x for x in re.split(rb'[\x00 \t]+', argv) if x.startswith(b'--type=')]
            if roles != [b'--type=renderer']:
                continue
            st = status(pid)
            if (st['NoNewPrivs'] == '1' and st['Seccomp'] == '2'
                    and int(st['Seccomp_filters']) > main_filters
                    and exact_descendant(pid) == born):
                return pid, born
        except (OSError, ValueError, KeyError):
            continue
    return None


def owned_window(env):
    tree = subprocess.check_output(['xwininfo', '-root', '-tree'], env=env,
                                   universal_newlines=True, timeout=3)
    matches = re.findall(r'(0x[0-9a-f]+)\s+"' + NONCE + r'[^"]*"', tree)
    for window in matches:
        prop = subprocess.check_output(['xprop', '-id', window, '_NET_WM_PID'],
                                       env=env, universal_newlines=True, timeout=3)
        info = subprocess.check_output(['xwininfo', '-id', window], env=env,
                                       universal_newlines=True, timeout=3)
        if (prop.strip().endswith(' = ' + str(PID)) and 'Map State: IsViewable' in info
                and exact_descendant(PID) == BIRTH):
            return True
    return False


def run():
    global PID, BIRTH
    if UID == 0 or socket.if_nameindex() != [(1, 'lo')]:
        raise RuntimeError('non-root loopback-only guest is required')
    with tempfile.TemporaryDirectory(prefix='chvm-current-') as work:
        env = os.environ.copy()
        env.update(DISPLAY=':84', XAUTHORITY=work + '/Xauthority')
        Path(env['XAUTHORITY']).touch(mode=0o600, exist_ok=False)
        subprocess.check_call(['xauth', 'add', ':84', 'MIT-MAGIC-COOKIE-1',
                               secrets.token_hex(16)], env=env, timeout=5)
        xvfb = subprocess.Popen(['Xvfb', ':84', '-screen', '0', '1280x800x24',
                                 '-nolisten', 'tcp', '-auth', env['XAUTHORITY']], env=env)
        browser = None
        try:
            for _ in range(28):
                p = subprocess.run(['xwininfo', '-root'], env=env, stdout=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL, timeout=3)
                if p.returncode == 0:
                    break
                if xvfb.poll() is not None:
                    raise RuntimeError('stock Xvfb stopped')
                time.sleep(0.25)
            else:
                raise RuntimeError('stock Xvfb never became ready')
            with http.server.HTTPServer((HOST, 0), Fixture) as server:
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    args = [str(LAUNCHER), '--user-data-dir=' + work + '/profile',
                            'http://{}:{}/{}'.format(HOST, server.server_port, NONCE)]
                    browser = subprocess.Popen(args, env=env)
                    PID = browser.pid
                    BIRTH = stat(PID)[1]
                    cutoff = time.monotonic() + 62
                    while browser.poll() is None and time.monotonic() < cutoff:
                        if GETS and POSTS and exact_descendant(PID) == BIRTH:
                            main = status(PID)
                            main_filters = int(main['Seccomp_filters'])
                            proof = render_sandbox(main_filters)
                            if proof and owned_window(env):
                                # Keeps the positive identity and filter comparison
                                # tied to the same still-live restricted renderer.
                                pid, born = proof
                                live = status(pid)
                                if (exact_descendant(pid) == born
                                        and live['NoNewPrivs'] == '1' and live['Seccomp'] == '2'
                                        and int(live['Seccomp_filters']) > main_filters):
                                    print('Owned window, browser-owned nonce GET/POST, '
                                          '137px rendered, and stable restricted renderer proved.',
                                          flush=True)
                                    return
                        time.sleep(0.25)
                    raise RuntimeError('current control incomplete: get={}, paint={}, browser_rc={}'
                                       .format(bool(GETS), bool(POSTS), browser.poll()))
                finally:
                    server.shutdown()
        finally:
            for child in (browser, xvfb):
                if child is not None and child.poll() is None:
                    child.terminate()
                    try:
                        child.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        child.kill()
                        child.wait(timeout=3)


if __name__ == '__main__':
    run()
