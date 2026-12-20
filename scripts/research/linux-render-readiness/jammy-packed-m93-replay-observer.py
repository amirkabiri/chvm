#!/usr/bin/env python3
"""Exercise the packed Chromium Linux preview in one private, loopback-only X11 session."""
import errno
import hashlib
import http.server
import importlib.util
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import stat
import subprocess
import sys
import threading
import time

def load_controls():
    spec = importlib.util.spec_from_file_location("jammy_runtime_controls",
                                                  "/var/lib/chvm-replay-runtime.py")
    if spec is None or spec.loader is None:
        raise RuntimeError("pinned runtime witness helpers unavailable")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


PIN = "93.0.4532.0"
PROVIDER = "chromium-linux-preview"
EXECUTABLE_SHA256 = "ad542ebc9ddb67c8cd1b5bf62bb1de216763835924cb19f15bb8b2cc379c5585"


def run(*args, timeout=20):
    return subprocess.run(args, check=True, text=True, capture_output=True, timeout=timeout).stdout.strip()


def wait_for(test, message, timeout=18):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if result := test():
            return result
        time.sleep(0.1)
    raise RuntimeError(message)


def refuse_egress(host_net):
    assert os.geteuid() != 0 and os.readlink("/proc/self/ns/net") != host_net
    assert {name for _, name in socket.if_nameindex()} == {"lo"}
    for family, address in [(socket.AF_INET, "203.0.113.1"), (socket.AF_INET6, "2001:db8::1")]:
        routes = json.loads(run("/usr/sbin/ip", "-j", "-4" if family == socket.AF_INET else "-6",
                                 "route", "show", "table", "all"))
        assert all(r.get("dev") == "lo" and r.get("dst") != "default" for r in routes)
        with socket.socket(family, socket.SOCK_STREAM) as sock:
            sock.settimeout(2)
            assert sock.connect_ex((address, 9)) in (errno.ENETUNREACH, errno.EHOSTUNREACH, errno.EADDRNOTAVAIL)


def peer_inode(client_port, server_port):
    local = f"0100007F:{client_port:04X}"
    remote = f"0100007F:{server_port:04X}"
    for line in Path("/proc/net/tcp").read_text().splitlines()[1:]:
        fields = line.split()
        if fields[1:4] == [local, remote, "01"]:
            return fields[9]
    return None


def commandline(pid):
    return (Path("/proc") / str(pid) / "cmdline").read_bytes().rstrip(b"\0").split(b"\0")


def renderer_role(args):
    # This pinned Linux zygote rewrites argv as a space-separated title after
    # fork (r888991 content/common/set_process_title.cc). A role token alone
    # never replaces live process ancestry, image or kernel sandbox evidence.
    return any(b"--type=renderer" in part.split() for part in args)


def process_stats(pid):
    lines = (Path("/proc") / str(pid) / "status").read_text().splitlines()
    return dict((key, value.strip()) for key, value in (line.split(":", 1) for line in lines if ":" in line))


def proc_start(pid):
    s = (Path("/proc") / str(pid) / "stat").read_text()
    return s[s.rfind(") ") + 2:].split()[19]


def owned_exe(pid, path, identity):
    p = Path("/proc") / str(pid)
    link = p / "exe"
    st = link.stat()
    return p.stat().st_uid == os.getuid() and os.readlink(link) == str(path) and (st.st_dev, st.st_ino) == identity


def proc_lineage(pid, broker):
    lineage = []
    seen = set()
    while pid > 1 and pid not in seen and len(lineage) < 20:
        seen.add(pid)
        data = (Path("/proc") / str(pid) / "stat").read_text()
        fields = data[data.rfind(") ") + 2:].split()
        lineage.append((pid, fields[19]))
        if pid == broker:
            return lineage
        pid = int(fields[1])
    return None


def sandboxed_renderer(broker, path, identity, observed):
    broker_filters = int(process_stats(broker)["Seccomp_filters"])
    for entry in Path("/proc").iterdir():
        if not entry.name.isdecimal():
            continue
        try:
            pid = int(entry.name)
            if pid == broker:
                continue
            lineage = proc_lineage(pid, broker)
            if not lineage:
                continue
            observed["sawBrowserDescendant"] = True
            args = commandline(pid)
            if not renderer_role(args):
                continue
            observed["sawRendererDescendant"] = True
            s = process_stats(pid)
            if (s["NoNewPrivs"] != "1" or s["Seccomp"] != "2"
                    or int(s["Seccomp_filters"]) <= broker_filters or proc_lineage(pid, broker) != lineage):
                continue
            observed["sawExpectedSandboxOnRenderer"] = True
            if owned_exe(pid, path, identity) and proc_lineage(pid, broker) == lineage:
                return True
        except (OSError, KeyError, IndexError, ValueError):
            continue
    return False

def windows(pid):
    result = subprocess.run(["xdotool", "search", "--onlyvisible", "--pid", str(pid)],
                            text=True, capture_output=True, timeout=5)
    return result.stdout.split() if result.returncode == 0 else []


def occupied_identity(path, home, cli, *, empty=False):
    # Parent is root-owned; the harness supplies only this literal sibling.
    assert path == home.parent / "occupied-preview"
    assert path.resolve(strict=True) == path and home.resolve(strict=True) == home
    parent, current_home, target = path.parent.lstat(), home.lstat(), path.lstat()
    assert stat.S_ISDIR(parent.st_mode) and parent.st_uid == 0 and not parent.st_mode & 0o022
    assert stat.S_ISDIR(target.st_mode) and stat.S_IMODE(target.st_mode) == 0o700
    assert target.st_uid == os.getuid() and target.st_gid == os.getgid()
    assert target.st_dev == parent.st_dev == current_home.st_dev
    assert target.st_ino != current_home.st_ino and target.st_dev != Path(cli).resolve(strict=True).stat().st_dev
    if empty:
        assert not any(path.iterdir())
    return target.st_dev, target.st_ino


def main():
    assert len(sys.argv) == 3 and os.environ.get("DISPLAY")
    runtime = load_controls()
    assert renderer_role([b"chrome", b"--type=renderer"])
    assert renderer_role([b"chrome --type=renderer --lang=en"])
    assert not renderer_role([b"chrome --type=renderer-fake", b"prefix--type=renderer"])
    assert not renderer_role([b"chrome --type=utility"])
    cli, host_net = sys.argv[1:]
    refuse_egress(host_net)
    request = ("93", "--provider", PROVIDER)
    home = Path(os.environ["CHVM_HOME"])
    provider = home / "providers" / PROVIDER
    info = json.loads(run(cli, "which", *request, "--json"))
    expected = provider / PIN / "chrome-linux" / "chrome"
    assert info == dict(schemaVersion=1, provider=PROVIDER, versionLabel=PIN, revision="888991",
                        executablePath=str(expected))
    with expected.open("rb") as f:
        digest = hashlib.sha256()
        while chunk := f.read(1024 * 1024):
            digest.update(chunk)
        assert digest.hexdigest() == EXECUTABLE_SHA256
    st = expected.stat()
    identity = st.st_dev, st.st_ino
    receipt = (provider / PIN / "verified-artifact.json").read_bytes()
    assert "Installed Chromium " + PIN in run(cli, "install", *request, timeout=25)
    assert (provider / PIN / "verified-artifact.json").read_bytes() == receipt
    assert not (home / "installed.json").exists()
    occupied = home.parent / "occupied-preview"
    original_occupied = occupied_identity(occupied, home, cli, empty=True)
    target = occupied
    for part in ("providers", PROVIDER, PIN):
        target = target / part
        target.mkdir(mode=0o700)
    target_stat = target.stat()
    blocked = subprocess.run((cli, "install", *request), text=True, capture_output=True, timeout=15,
                             env={**os.environ, "CHVM_HOME": str(occupied)})
    assert blocked.returncode == 1 and "does not match" in blocked.stderr and not list(target.iterdir())
    assert (target.stat().st_dev, target.stat().st_ino) == (target_stat.st_dev, target_stat.st_ino)
    assert occupied_identity(occupied, home, cli) == original_occupied
    print(json.dumps({"packedExactLocator": True, "offlineInstallReuse": True, "unchangedReceipt": True,
                      "existingEmptyDestinationRefused": True}), flush=True)

    profiles = provider / "launch-profiles"
    assert not profiles.exists()
    broker = 0
    start = None
    namespace = os.readlink("/proc/self/ns/net")
    before = runtime.runtime_snapshot(namespace)
    pidfd = None
    nonce = secrets.token_hex(16)
    title = "CHVM M93 local " + nonce
    rendered = threading.Event()
    observed = {name: False for name in (
        'ownedVisibleWindow', 'pageGet', 'getExactVersion', 'getOwnedSocket', 'pagePost',
        'postExactVersion', 'postOwnedSocket', 'postLayout137', 'sawBrowserDescendant', 'sawRendererDescendant',
        'sawExpectedSandboxOnRenderer', 'sawExactRendererImage', 'sawLocalPageTitle',
    )}

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, status, body=b"", mime="text/plain; charset=utf-8"):
            self.send_response(status)
            self.send_header("Content-Type", mime)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; "
                             + "script-src 'nonce-" + nonce + "'; connect-src 'self'")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def observe_peer(self, key):
            agent = self.headers.get("User-Agent", "")
            exact = any(part in ("Chrome/" + PIN, "Chromium/" + PIN) for part in agent.split())
            owned = bool(broker and start and runtime.owns_peer(
                broker, start, expected, identity, peer_inode(self.client_address[1], self.server.server_port)))
            observed[key + "ExactVersion"] |= exact
            observed[key + "OwnedSocket"] |= owned
            return exact and owned

        def do_GET(self):
            if self.path != "/local/" + nonce:
                self.reply(404)
                return
            observed["pageGet"] = True
            if not self.observe_peer("get"):
                self.reply(409)
                return
            body = (f"<!doctype html><title>Loaded {title}</title>"
                    "<div id='fixture' style='width:137px'>Exact Chromium 93</div>"
                    f"<script nonce='{nonce}'>requestAnimationFrame(()=>requestAnimationFrame(async()=>{{"
                    "const width=document.querySelector('#fixture').getBoundingClientRect().width;"
                    f"const reply=await fetch('/done/{nonce}',{{method:'POST',body:String(width)}});"
                    f"if(reply.ok)document.title='{title}';"
                    " }));</script>").encode()
            self.reply(200, body, "text/html; charset=utf-8")

        def do_POST(self):
            if self.path != "/done/" + nonce or self.headers.get("Content-Length") != "3":
                self.reply(409)
                return
            observed["pagePost"] = True
            peer_ok = self.observe_peer("post")
            layout_ok = self.rfile.read(3) == b"137"
            observed["postLayout137"] |= layout_ok
            renderer_ok = sandboxed_renderer(broker, expected, identity, observed)
            observed["sawExactRendererImage"] |= renderer_ok
            if not peer_ok or not layout_ok or not renderer_ok:
                self.reply(409)
                return
            self.reply(200, b"ok")
            rendered.set()

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        fixture_thread = threading.Thread(target=server.serve_forever, daemon=True)
        fixture_thread.start()
        try:
            assert run(cli, "open", *request) == "Chromium " + PIN + " launch dispatched."
            members = list(profiles.iterdir())
            assert len(members) == 1
            profile = members[0]
            pst = profile.lstat()
            assert stat.S_ISDIR(pst.st_mode) and stat.S_IMODE(pst.st_mode) == 0o700 and pst.st_uid == os.getuid()

            def find_broker():
                for entry in Path("/proc").iterdir():
                    if not entry.name.isdecimal():
                        continue
                    try:
                        p = int(entry.name)
                        args = commandline(p)
                        if (os.getpgid(p) == p and owned_exe(p, expected, identity)
                                and os.readlink(entry / "ns/net") == namespace
                                and args[1:] == [os.fsencode("--user-data-dir=" + str(profile)), b"--no-first-run",
                                                 b"--no-default-browser-check", b"--disable-background-networking",
                                                 b"about:blank"]):
                            return p
                    except OSError:
                        continue
                return 0

            broker = wait_for(find_broker, "No exact packed Chromium browser process")
            start = proc_start(broker)
            pidfd = os.pidfd_open(broker)
            assert proc_start(broker) == start and owned_exe(broker, expected, identity)
            window = wait_for(lambda: next(iter(windows(broker)), None), "No visible Chromium window")
            assert run("xdotool", "getwindowpid", window) == str(broker)
            observed["ownedVisibleWindow"] = True
            for _ in range(4):
                if rendered.is_set():
                    break
                assert proc_start(broker) == start and owned_exe(broker, expected, identity)
                run("xdotool", "windowactivate", "--sync", window)
                assert run("xdotool", "getactivewindow") == window
                run("xdotool", "key", "--clearmodifiers", "ctrl+l")
                run("xdotool", "type", "--clearmodifiers", f"http://127.0.0.1:{server.server_port}/local/{nonce}")
                run("xdotool", "key", "Return")
                if rendered.wait(4):
                    break
                observed["sawLocalPageTitle"] |= title in run("xdotool", "getwindowname", window)
            assert rendered.is_set(), "No protected owned Chromium nonce render"
            wait_for(lambda: title in run("xdotool", "getwindowname", window), "Local title not in owned window")
            assert run("xdotool", "getwindowpid", window) == str(broker)
            assert run("xdotool", "getactivewindow") == window
            assert proc_start(broker) == start and owned_exe(broker, expected, identity)
            observed["sawLocalPageTitle"] = True
            assert all(observed.values())
            final_renderer = sandboxed_renderer(broker, expected, identity, observed)
            assert final_renderer
        finally:
            server.shutdown()
            fixture_thread.join(timeout=3)
            assert not fixture_thread.is_alive(), "fixture did not retire"
            if pidfd is not None:
                try:
                    signal.pidfd_send_signal(pidfd, signal.SIGTERM)
                except ProcessLookupError:
                    pass
                finally:
                    os.close(pidfd)
            quiet = 0
            cutoff = time.monotonic() + 5
            while time.monotonic() < cutoff:
                if runtime.lane_is_quiet(before, runtime.runtime_snapshot(namespace), broker):
                    quiet += 1
                    if quiet == 2:
                        break
                else:
                    quiet = 0
                time.sleep(0.2)
            assert quiet == 2, "browser session still live or opaque"
    assert (provider / PIN / "verified-artifact.json").read_bytes() == receipt
    assert not (home / "installed.json").exists()
    refuse_egress(host_net)
    print(json.dumps({"packedGuiObservations": observed, "browserVersion": PIN,
                      "trustedNonceLayout": 137, "cleanRetirement": True,
                      "unchangedReceiptAfterOpen": True}), flush=True)


if __name__ == "__main__":
    main()
