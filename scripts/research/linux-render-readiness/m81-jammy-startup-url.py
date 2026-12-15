#!/usr/bin/env python3
"""One fixed pair of direct Chromium-family X11 probes, not a product test."""
import errno
import contextlib
import struct
import zipfile
from pathlib import PurePosixPath
import hashlib
import http.server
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

PINS = (("control", "159.0.8154.59", "chrome-linux64/chrome", 208943154,
         "90a50ae501264dcba9ebacf3986475a8ca4fc42c455d06e431da85bea4cca423", "159.0.0.0"),
        ("candidate", "81.0.4044.0", "chrome-linux/chrome", 129796429,
         "0817d65aa1e4bd7e3a3f3d7f74cc5c91d3897230de9d58ba2912b3f77d8a4522", "81.0.4044.0"))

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
    assert os.getuid() == os.geteuid() != 0 and os.readlink("/proc/self/ns/net") != host_net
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


def runtime_snapshot(namespace):
    """Return live (PID,birth) identities; never signal based on this scan."""
    live = {}
    for entry in Path("/proc").iterdir():
        if not entry.name.isdecimal():
            continue
        try:
            pid = int(entry.name)
            s = (entry / "stat").read_text()
            fields = s[s.rfind(") ") + 2:].split()
            if fields[0] in ("Z", "X"):
                continue  # Neither can navigate or retain live sockets.
            sid, born = int(fields[3]), fields[19]
            try:
                here = os.readlink(entry / "ns/net") == namespace
                opaque = False
            except PermissionError:
                # A renderer may become nondumpable. If a newly seen same-user
                # process cannot be scoped, the candidate must not start.
                here = False
                ids = process_stats(pid)["Uid"].split()
                opaque = str(os.getuid()) in ids
            if proc_start(pid) != born:
                continue
            live[(pid, born)] = (here, opaque, sid)
        except (FileNotFoundError, ProcessLookupError):
            continue  # The process had already exited.
    return live


def lane_is_quiet(previous, current, browser_sid):
    for identity, (here, opaque, sid) in current.items():
        if browser_sid and sid == browser_sid:
            return False
        if identity not in previous and (here or opaque):
            return False
    return True


def prove_lane_exited(child, pidfd, before, namespace):
    """Retire only the held original broker. Any live residue is a hard stop."""
    try:
        if child is not None:
            if pidfd is not None:
                try:
                    signal.pidfd_send_signal(pidfd, signal.SIGTERM)
                except ProcessLookupError:
                    pass  # The original held process is already gone.
            elif child.poll() is None:
                raise RuntimeError("live-broker-had-no-pidfd")
            child.wait(timeout=5)
        # Reap the broker even if it self-exited, then independently make sure
        # no live member of its session or newly created namespace task remains,
        # including detached helpers. Require two consecutive quiet samples.
        quiet_samples = 0
        cutoff = time.monotonic() + 5
        while time.monotonic() < cutoff:
            if lane_is_quiet(before, runtime_snapshot(namespace), child.pid if child else None):
                quiet_samples += 1
                if quiet_samples == 2:
                    return
            else:
                quiet_samples = 0
            time.sleep(0.2)
        raise RuntimeError("live-or-uncertain-lane-residue")
    finally:
        if pidfd is not None:
            os.close(pidfd)


def owns_peer(broker, born, expected, identity, inode):
    if not inode or inode == "0":
        return False
    expected_socket = f"socket:[{inode}]"
    for process in Path("/proc").iterdir():
        if not process.name.isdecimal():
            continue
        try:
            pid = int(process.name)
            lineage = proc_lineage(pid, broker)
            if not lineage or lineage[-1] != (broker, born) or not owned_exe(pid, expected, identity):
                continue
            for fd in (process / "fd").iterdir():
                try:
                    if os.readlink(fd) == expected_socket and proc_lineage(pid, broker) == lineage:
                        return True
                except OSError:
                    continue
        except OSError:
            continue
    return False


def commandline(pid):
    return (Path("/proc") / str(pid) / "cmdline").read_bytes().rstrip(b"\0").split(b"\0")


def renderer_role(args):
    # This pinned Linux zygote rewrites argv as a space-separated title after
    # fork (r888991 content/common/set_process_title.cc). A role token alone
    # never replaces live process ancestry, image or kernel sandbox evidence.
    roles = [token for part in args for token in part.split() if token.startswith(b"--type=")]
    return roles == [b"--type=renderer"]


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


def sandboxed_renderer(broker, born, path, identity, observed):
    broker_filters = int(process_stats(broker)["Seccomp_filters"])
    for entry in Path("/proc").iterdir():
        if not entry.name.isdecimal():
            continue
        try:
            pid = int(entry.name)
            if pid == broker:
                continue
            lineage = proc_lineage(pid, broker)
            if not lineage or lineage[-1] != (broker, born):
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
                return pid, lineage
        except (OSError, KeyError, IndexError, ValueError):
            continue
    return False

def windows(pid):
    result = subprocess.run(["xdotool", "search", "--onlyvisible", "--pid", str(pid)],
                            text=True, capture_output=True, timeout=5)
    return result.stdout.split() if result.returncode == 0 else []


def digest(fp):
    return hashlib.file_digest(fp, "sha256").hexdigest() if hasattr(hashlib, "file_digest") else chunks(fp)


def chunks(fp):
    h = hashlib.sha256()
    while block := fp.read(1 << 20):
        h.update(block)
    return h.hexdigest()


def stage(lab, pin):
    slot, _, member, size, sha, _ = pin
    root = lab / slot
    assert root.is_dir() and root.stat().st_uid == os.getuid()
    archive = root / "browser.zip"
    assert archive.stat().st_size == size
    with archive.open("rb") as fp:
        assert digest(fp) == sha
        fp.seek(0)
        with zipfile.ZipFile(fp) as z:
            tree = root / "tree"
            tree.mkdir(mode=0o700)
            records = z.infolist()
            assert 1 <= len(records) <= 2000 and sum(x.file_size for x in records) <= (900 << 20)
            entries = {}
            for x in records:
                # Deliberately refuse symlinks, special files, duplicate names,
                # parent traversal, permissions that could introduce set-ID bits.
                raw = x.orig_filename.removesuffix("/")
                kind = stat.S_IFMT(x.external_attr >> 16)
                p = PurePosixPath(raw)
                assert raw == str(p) and not p.is_absolute() and p.parts and ".." not in p.parts
                assert "\\" not in raw and ":" not in raw and all(32 <= ord(c) < 127 for c in raw)
                assert p not in entries and not ((x.external_attr >> 16) & 0o6000)
                assert kind in ((0, stat.S_IFDIR) if x.is_dir() else (0, stat.S_IFREG))
                entries[p] = x
            expected = PurePosixPath(member)
            assert expected in entries and not entries[expected].is_dir() and (entries[expected].external_attr >> 16) & 0o100
            for p, x in entries.items():
                assert all(parent not in entries or entries[parent].is_dir() for parent in p.parents)
                dst = tree / p
                if x.is_dir():
                    dst.mkdir(mode=0o700, parents=True, exist_ok=True)
                else:
                    dst.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                    with z.open(x) as inp, dst.open("xb") as out:
                        while data := inp.read(1 << 20):
                            out.write(data)
                    dst.chmod(0o700 if (x.external_attr >> 16) & 0o100 else 0o600)
            with (tree / expected).open("rb") as ff:
                h = ff.read(20)
                assert h.startswith(b"\x7fELF\x02\x01") and struct.unpack_from("<H", h, 18)[0] == 62
                ff.seek(0)
                (root / "exe.sha256").write_text(digest(ff) + "\n")
    print(slot + ": locked archive and exact regular ELF staged without execution", flush=True)


def probe(lab, pin):
    slot, version, member, _, _, user_agent = pin
    work = lab / slot
    expected = work / "tree" / member
    profile = work / "profile"
    profile.mkdir(mode=0o700)
    exe = os.open(expected, os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW)
    with contextlib.ExitStack() as resources:
        resources.callback(os.close, exe)
        st = os.fstat(exe)
        assert stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid() and st.st_nlink == 1
        assert stat.S_IMODE(st.st_mode) == 0o700
        with os.fdopen(os.dup(exe), "rb") as inp:
            assert digest(inp) == (work / "exe.sha256").read_text().strip()
        identity = (st.st_dev, st.st_ino)
        observe(work, version, user_agent, expected, profile, exe, identity)


def observe(work, version, ua_version, expected, profile, exe, identity):
    broker = 0
    start = None
    namespace = os.readlink("/proc/self/ns/net")
    nonce = secrets.token_hex(16)
    title = "CHVM " + version + " local " + nonce
    rendered = threading.Event()
    identity_ready = threading.Event()
    initial_local_navigation = version == '81.0.4044.0'
    recorded_renderer = None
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
            exact = any(part in ("Chrome/" + ua_version, "Chromium/" + ua_version,
                                 "Chrome/" + version, "Chromium/" + version) for part in agent.split())
            owned = bool(identity_ready.wait(3) and broker and owns_peer(broker, start, expected, identity, peer_inode(self.client_address[1], self.server.server_port)))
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
                    "<div id='fixture' style='width:137px'>Exact local Chromium</div>"
                    f"<script nonce='{nonce}'>requestAnimationFrame(()=>requestAnimationFrame(async()=>{{"
                    "const width=document.querySelector('#fixture').getBoundingClientRect().width;"
                    f"const reply=await fetch('/done/{nonce}',{{method:'POST',body:String(width)}});"
                    f"if(reply.ok)document.title='{title}';"
                    " }));</script>").encode()
            self.reply(200, body, "text/html; charset=utf-8")

        def do_POST(self):
            nonlocal recorded_renderer
            if self.path != "/done/" + nonce or self.headers.get("Content-Length") != "3":
                self.reply(409)
                return
            observed["pagePost"] = True
            peer_ok = self.observe_peer("post")
            layout_ok = self.rfile.read(3) == b"137"
            observed["postLayout137"] |= layout_ok
            renderer_ok = sandboxed_renderer(broker, start, expected, identity, observed)
            observed["sawExactRendererImage"] |= bool(renderer_ok)
            if not peer_ok or not layout_ok or not renderer_ok:
                self.reply(409)
                return
            recorded_renderer = renderer_ok
            self.reply(200, b"ok")
            rendered.set()


    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        child = None
        pidfd = None
        before = runtime_snapshot(namespace)
        phase = "dispatch"
        diag = []
        try:
            st = expected.lstat()
            assert (st.st_dev, st.st_ino) == identity
            env = {k: os.environ[k] for k in ("DISPLAY", "XAUTHORITY")}
            env.update(PATH="/usr/bin:/bin", LANG="C.UTF-8", HOME=str(work))
            target = f'http://127.0.0.1:{server.server_port}/local/{nonce}'
            launch_target = target if initial_local_navigation else 'about:blank'
            args = [str(expected), "--user-data-dir=" + str(profile), "--no-first-run",
                    "--no-default-browser-check", "--disable-background-networking", launch_target]
            child = subprocess.Popen(args, executable="/proc/self/fd/" + str(exe), pass_fds=(exe,),
                                     env=env, start_new_session=True, stdout=subprocess.DEVNULL,
                                     stderr=subprocess.PIPE, stdin=subprocess.DEVNULL)
            try:
                pidfd = os.pidfd_open(child.pid)
            except ProcessLookupError:
                assert child.poll() is not None
                raise RuntimeError("broker-exited-before-pidfd")
            def capture():
                import re
                fragment = b""
                categories = ((b"No usable sandbox", "no-usable-sandbox"), (b"ZygoteHostImpl", "zygote"),
                              (b"error while loading shared libraries", "missing-library"),
                              (b"FATAL:", "other-fatal"), (b"Check failed", "check-failed"))
                while data := child.stderr.read1(1024):
                    fragment += data
                    if not diag:
                        for pattern, label in categories:
                            if re.search(pattern, fragment, re.IGNORECASE):
                                diag.append(label)
                                break
                    fragment = fragment[-256:]
            threading.Thread(target=capture, daemon=True).start()
            broker = child.pid
            start = proc_start(broker)
            assert (owned_exe(broker, expected, identity) and os.getpgid(broker) == broker
                    and os.readlink("/proc/" + str(broker) + "/ns/net") == namespace
                    and commandline(broker) == [os.fsencode(x) for x in args])
            identity_ready.set()
            phase = "owned-window"
            def visible():
                if child.poll() is not None:
                    raise RuntimeError("browser-exited")
                return next(iter(windows(broker)), None)
            window = wait_for(visible, "visible-window-missing", timeout=12)
            assert run("xdotool", "getwindowpid", window) == str(broker)
            observed["ownedVisibleWindow"] = True
            phase = "local-navigation"
            if not initial_local_navigation:
                run("xdotool", "windowactivate", "--sync", window)
                assert run("xdotool", "getactivewindow") == window
                run("xdotool", "key", "--clearmodifiers", "ctrl+l")
                run("xdotool", "type", "--clearmodifiers", target)
                run("xdotool", "key", "Return")
            assert rendered.wait(12), "protected-nonce-render-missing"
            phase = "live-recheck"
            wait_for(lambda: title in run("xdotool", "getwindowname", window), "local-title-missing", timeout=5)
            assert (window in windows(broker) and run("xdotool", "getwindowpid", window) == str(broker)
                    and proc_start(broker) == start and owned_exe(broker, expected, identity)
                    and recorded_renderer)
            renderer, lineage = recorded_renderer
            final_stats = process_stats(renderer)
            assert (proc_lineage(renderer, broker) == lineage and owned_exe(renderer, expected, identity)
                    and final_stats["NoNewPrivs"] == "1" and final_stats["Seccomp"] == "2"
                    and int(final_stats["Seccomp_filters"]) > int(process_stats(broker)["Seccomp_filters"]))
            observed["sawLocalPageTitle"] = True
            print(json.dumps({"version": version, "navigation": "startup-url" if initial_local_navigation else "keyboard",
                              "ownedVisibleGui": True,
                              "browserOwnedLoopbackLayout": 137, "liveRestrictedRendererDescendant": True,
                              "committingRendererPidProved": False}), flush=True)
        except Exception:
            # No raw output, URL/nonce, profile, inherited settings, or stack from the browser.
            print(json.dumps({"version": version, "navigation": "startup-url" if initial_local_navigation else "keyboard",
                              "stoppedAt": phase, "diagnostic": next(iter(diag), None),
                              "browserExit": child.poll() if child else None, "observed": observed}), flush=True)
            raise SystemExit("native GUI witness missing")
        finally:
            server.shutdown()
            try:
                prove_lane_exited(child, pidfd, before, namespace)
            except (OSError, RuntimeError, subprocess.TimeoutExpired):
                raise SystemExit("browser lane not clean; no further browser will start")
    print(json.dumps({"version": version, "browserLaneFullyExited": True}), flush=True)


def self_test():
    assert renderer_role([b"chrome", b"--type=renderer"])
    assert renderer_role([b"chrome --type=renderer --lang=en"])
    assert not renderer_role([b"chrome --type=renderer-fake", b"prefix--type=renderer"])
    assert not renderer_role([b"chrome --type=renderer", b"--type=utility"])
    assert not renderer_role([b"chrome --type=utility"])
    assert len(PINS) == 2 and [p[0] for p in PINS] == ["control", "candidate"]
    baseline = {(40, "1"): (True, False, 30), (41, "2"): (False, True, 41)}
    assert lane_is_quiet(baseline, dict(baseline), 50)
    assert lane_is_quiet(baseline, dict(baseline), None)
    assert lane_is_quiet(baseline, {**baseline, (50, "reused"): (False, False, 22)}, 50)
    assert not lane_is_quiet(baseline, {**baseline, (52, "old-session"): (False, False, 50)}, 50)
    assert not lane_is_quiet(baseline, {**baseline, (53, "detached"): (True, False, 53)}, 50)
    assert not lane_is_quiet(baseline, {**baseline, (41, "new-birth"): (False, True, 41)}, 50)
    assert not lane_is_quiet(baseline, {**baseline, (40, "new-birth"): (True, False, 30)}, 50)
    print("Inert renderer, quiet-lane, and PID birth controls passed")


def main():
    if sys.argv[1:] == ["--self-test"]:
        self_test()
    elif len(sys.argv) == 3 and sys.argv[1] == "--stage":
        lab = Path(sys.argv[2]).resolve(strict=True)
        for pin in PINS:
            stage(lab, pin)
    elif len(sys.argv) == 4 and sys.argv[1] == "--isolated":
        assert set(os.environ) <= {"HOME", "PATH", "LANG", "XAUTHORITY", "DISPLAY"}
        assert os.environ.get("DISPLAY") and os.environ.get("XAUTHORITY")
        refuse_egress(sys.argv[3])
        lab = Path(sys.argv[2]).resolve(strict=True)
        for pin in PINS:
            probe(lab, pin)
    else:
        raise SystemExit("expected closed fixture mode")


if __name__ == "__main__":
    main()
