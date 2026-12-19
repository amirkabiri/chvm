#!/usr/bin/env python3
"""Pinned maintained/M93/later-M92 X11 evidence in separate disconnected guests."""
import base64
import errno
import ctypes as ct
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
import tempfile
import threading
import time

CONTROL = ("control", "159.0.8154.112", "chrome-linux64/chrome", 209036698,
           "6b10f4a9d82f26bff4c2ad4884f3ff955245de7cd8c9ec0745eee485fdd2f4eb", "159.0.0.0")
M93 = ("m93", "93.0.4532.0", "chrome-linux/chrome", 146202363,
       "bb92dd89f02b7d9fcafadebf07994706555c96ccf9fe949572be04e4fa1ddaa2", "93.0.4532.0")
M92 = ("m92", "92.0.4515.0", "chrome-linux/chrome", 145820959,
       "9122a031bcd8152d121fc4a6c8049ca857049b226150419947c341849ab37da9", "92.0.4515.0")
ROLES = {"control": CONTROL, "m93": M93, "m92": M92}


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


def probe(lab, pin, lane, fixture):
    slot, version, member, _, _, user_agent = pin
    assert lane in ROLE_LANES[slot]
    work = lab / slot
    expected = work / "tree" / member
    exe = os.open(expected, os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW)
    with contextlib.ExitStack() as resources:
        resources.callback(os.close, exe)
        st = os.fstat(exe)
        assert stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid() and st.st_nlink == 1
        assert stat.S_IMODE(st.st_mode) == 0o700
        with os.fdopen(os.dup(exe), "rb") as inp:
            assert digest(inp) == (work / "exe.sha256").read_text().strip()
        identity = (st.st_dev, st.st_ino)
        with tempfile.TemporaryDirectory(prefix="lane-", dir=work) as private:
            profile = Path(private) / "profile"
            profile.mkdir(mode=0o700)
            return observe(Path(private), version, user_agent, expected, profile, exe, identity, lane, fixture)



# Fixed stock Xvfb, one owned window and one in-memory pattern. No capture artifact.
TILE = 24
COLORS = (0xe73b35, 0x4ab84c, 0x2f6adb, 0xdcb731, 0x883cc8, 0x16b4a7, 0x8b4b24, 0xe744a1)

def pixel_pattern(pixel, width, height, colors):
    for y in range(0, height - TILE - 3, 12):
        for x in range(0, width - 3 * TILE - 3, 12):
            if pixel(x, y) != colors[0]:
                continue
            if all(pixel(x + i % 4 * TILE, y + i // 4 * TILE) == value
                   for i, value in enumerate(colors)):
                # Demand a matching interior patch rather than isolated pixels.
                if all(pixel(x + i % 4 * TILE + dx, y + i // 4 * TILE + dy) == value
                       for i, value in enumerate(colors) for dx, dy in ((3, 0), (0, 3), (3, 3))):
                    return True
    return False


def capture_geometry(width, height, depth, x, y, root_width, root_height):
    if depth != 24:
        return "depth-not-24"
    if not (1 <= width <= 1024 and 1 <= height <= 768):
        return "size-out-of-bounds"
    if not (0 <= x and 0 <= y and x + width <= root_width and y + height <= root_height):
        return "outside-screen"
    return None


def owned_pixels(window, colors):
    assert window.isdecimal()
    lib = ct.CDLL("libX11.so.6")
    handle, ulong, uint, integer = ct.c_void_p, ct.c_ulong, ct.c_uint, ct.c_int
    signatures = {
        "XOpenDisplay": ([ct.c_char_p], handle),
        "XCloseDisplay": ([handle], integer),
        "XGetGeometry": ([handle, ulong, ct.POINTER(ulong), ct.POINTER(integer),
                          ct.POINTER(integer), ct.POINTER(uint), ct.POINTER(uint),
                          ct.POINTER(uint), ct.POINTER(uint)], integer),
        "XTranslateCoordinates": ([handle, ulong, ulong, integer, integer,
                                  ct.POINTER(integer), ct.POINTER(integer), ct.POINTER(ulong)], integer),
        "XGetImage": ([handle, ulong, integer, integer, uint, uint, ulong, integer], handle),
        "XGetPixel": ([handle, integer, integer], ulong),
        "XDestroyImage": ([handle], integer),
    }
    for name, (args, result) in signatures.items():
        function = getattr(lib, name)
        function.argtypes, function.restype = args, result

    protocol_errors = False
    callback_type = ct.CFUNCTYPE(integer, handle, handle)
    def reject_error(_display, _event):
        nonlocal protocol_errors
        protocol_errors = True
        return 0
    callback = callback_type(reject_error)
    lib.XSetErrorHandler.argtypes = [callback_type]
    lib.XSetErrorHandler.restype = handle
    previous_handler = lib.XSetErrorHandler(callback)
    display = None
    info = {}

    def result(category):
        return {"category": "x-protocol-error" if protocol_errors else category, **info}

    def geometry(drawable):
        root, x, y = ulong(), integer(), integer()
        width, height, border, depth = uint(), uint(), uint(), uint()
        if not lib.XGetGeometry(display, drawable, ct.byref(root), ct.byref(x), ct.byref(y),
                                ct.byref(width), ct.byref(height), ct.byref(border), ct.byref(depth)):
            return None
        return root.value, width.value, height.value, depth.value

    try:
        display = lib.XOpenDisplay(None)
        if not display:
            return result("display-unavailable")
        bounds = geometry(int(window))
        if bounds is None or protocol_errors:
            return result("window-geometry-unavailable")
        root, width, height, depth = bounds
        info.update(width=width, height=height, depth=depth)
        screen = geometry(root)
        if screen is None or protocol_errors:
            return result("screen-geometry-unavailable")
        _, root_width, root_height, _ = screen
        info.update(rootWidth=root_width, rootHeight=root_height)
        x, y, child = integer(), integer(), ulong()
        if not lib.XTranslateCoordinates(display, int(window), root, 0, 0, ct.byref(x), ct.byref(y),
                                         ct.byref(child)) or protocol_errors:
            return result("screen-translation-unavailable")
        info.update(x=x.value, y=y.value)
        if rejected := capture_geometry(width, height, depth, x.value, y.value, root_width, root_height):
            return result(rejected)
        image = lib.XGetImage(display, int(window), 0, 0, width, height, 0xffffff, 2)
        if not image:
            return result("image-unavailable")
        try:
            if protocol_errors:
                return result("x-protocol-error")
            match = pixel_pattern(lambda px, py: lib.XGetPixel(image, px, py), width, height, colors)
            return result("matched" if match else "pattern-not-found")
        finally:
            lib.XDestroyImage(image)
    finally:
        if display:
            lib.XCloseDisplay(display)
        # Xlib's handler is global; restore it before releasing the callback.
        lib.XSetErrorHandler.argtypes = [handle]
        lib.XSetErrorHandler(previous_handler)


ROLE_LANES = {"control": ("http", "data"), "m93": ("data",), "m92": ("data",)}
CSP = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'"


def static_fixture(nonce):
    assert len(nonce) == 32 and all(c in "0123456789abcdef" for c in nonce)
    title = "CHVM STATIC " + nonce
    colors = tuple(sorted(COLORS, key=lambda color: hashlib.sha256(f"{nonce}:{color}".encode()).digest()))
    blocks = []
    for row in (colors[:4], colors[4:]):
        tiles = "".join(f'<span style="background:#{color:06x}"></span>' for color in row)
        blocks.append(f'<div class="row">{tiles}</div>')
    body = (f'<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="{CSP}">'
            f'<title>{title}</title><style>body{{margin:24px}}.row{{height:{TILE}px}}'
            f'span{{display:inline-block;width:{TILE}px;height:{TILE}px;vertical-align:top}}</style>'
            + "".join(blocks)).encode("ascii")
    return nonce, title, colors, body


def data_target(body):
    return "data:text/html;base64," + base64.b64encode(body).decode("ascii")


def input_admitted(lane, observed):
    if lane == "http":
        return all(observed[key] for key in ("pageGet", "getExactVersion", "getOwnedSocket", "authorizedPageResponse"))
    assert lane == "data"
    return True  # Fixed in-process content; no server or HTTP receipt in this lane.


@contextlib.contextmanager
def navigation_target(lane, body, nonce, handler, server_fault):
    if lane == "data":
        yield data_target(body)
        return
    assert lane == "http"

    class Server(http.server.ThreadingHTTPServer):
        def handle_error(self, _request, _address):
            server_fault.set()  # Never print the fixture path, nonce, address, or traceback.

    with Server(("127.0.0.1", 0), handler) as server:
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/local/{nonce}"
        finally:
            server.shutdown()
            worker.join(timeout=3)
            assert not worker.is_alive(), "fixture-server-not-clean"


def observe(work, version, ua_version, expected, profile, exe, identity, lane, fixture):
    broker = 0
    start = None
    namespace = os.readlink("/proc/self/ns/net")
    nonce, title, colors, body = fixture
    identity_ready = threading.Event()
    server_fault = threading.Event()
    observed = {name: False for name in (
        'ownedVisibleWindow', 'pageGet', 'getExactVersion', 'getOwnedSocket',
        'authorizedPageResponse', 'sawExactStaticTitle', 'sawActiveOwnedWindow', 'sawVisiblePixelPattern',
        'sawBrowserDescendant', 'sawRendererDescendant', 'sawExpectedSandboxOnRenderer', 'sawExactRendererImage',
    )}

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, status, body=b"", mime="text/plain; charset=utf-8"):
            self.send_response(status)
            self.send_header("Content-Type", mime)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Security-Policy", CSP)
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
            self.reply(200, body, "text/html; charset=utf-8")
            observed["authorizedPageResponse"] = True


    with navigation_target(lane, body, nonce, Handler, server_fault) as target:
        child = None
        pidfd = None
        before = runtime_snapshot(namespace)
        phase = "dispatch"
        diag = []
        paint = {"category": "not-attempted"}
        try:
            st = expected.lstat()
            assert (st.st_dev, st.st_ino) == identity
            env = {k: os.environ[k] for k in ("DISPLAY", "XAUTHORITY")}
            env.update(PATH="/usr/bin:/bin", LANG="C.UTF-8", HOME=str(work))
            args = [str(expected), "--user-data-dir=" + str(profile), "--no-first-run",
                    "--no-default-browser-check", "--disable-background-networking",
                    "--window-size=800,600", "--window-position=24,24", "--force-device-scale-factor=1", target]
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
            phase = "independent-gui-witnesses"
            suffixes = ("", " - Chromium", " - Google Chrome", " - Google Chrome for Testing")
            expires = time.monotonic() + 12
            complete = False
            while time.monotonic() < expires:
                assert child.poll() is None, "broker-exited-while-observing"
                assert not server_fault.is_set(), "fixture-server-failed"
                renderer = sandboxed_renderer(broker, start, expected, identity, observed)
                observed["sawExactRendererImage"] |= bool(renderer)
                if (input_admitted(lane, observed) and window in windows(broker)
                        and run("xdotool", "getwindowpid", window) == str(broker)
                        and proc_start(broker) == start and owned_exe(broker, expected, identity)):
                    name = run("xdotool", "getwindowname", window)
                    exact_title_now = any(name == title + suffix for suffix in suffixes)
                    observed["sawExactStaticTitle"] |= exact_title_now
                    active = subprocess.run(["xdotool", "getactivewindow"], text=True, capture_output=True, timeout=3)
                    active_now = active.returncode == 0 and active.stdout.strip() == window
                    observed["sawActiveOwnedWindow"] |= active_now
                    if active_now:
                        paint = owned_pixels(window, colors)
                    painted_now = active_now and paint["category"] == "matched"
                    observed["sawVisiblePixelPattern"] |= painted_now
                    if renderer and active_now and painted_now and exact_title_now:
                        pid, lineage = renderer
                        final_stats = process_stats(pid)
                        complete = (window in windows(broker)
                                    and run("xdotool", "getwindowpid", window) == str(broker)
                                    and proc_start(broker) == start and owned_exe(broker, expected, identity)
                                    and proc_lineage(pid, broker) == lineage and owned_exe(pid, expected, identity)
                                    and final_stats["NoNewPrivs"] == "1" and final_stats["Seccomp"] == "2"
                                    and int(final_stats["Seccomp_filters"]) > int(process_stats(broker)["Seccomp_filters"]))
                        if complete:
                            break
                time.sleep(0.2)
            assert not server_fault.is_set(), "fixture-server-failed"
        except Exception:
            # Keep only the bounded phase/category and the process state before our cleanup.
            complete = False
            stopped_at = phase
        else:
            stopped_at = None if complete else phase
        finally:
            exit_before_teardown = child.poll() if child else None
            diagnostic_before_teardown = next(iter(diag), None)
            try:
                prove_lane_exited(child, pidfd, before, namespace)
            except (OSError, RuntimeError, subprocess.TimeoutExpired):
                raise SystemExit("browser lane not clean; no further browser will start")
    print(json.dumps({"version": version, "lane": lane, "navigation": "startup-url",
                      "qualifiedWitnessesCoObserved": complete, "browserLaneFullyExited": True,
                      "committingRendererPidProved": False, "observed": observed,
                      "stoppedAt": stopped_at, "diagnostic": diagnostic_before_teardown if not complete else None,
                      "browserExitBeforeTeardown": exit_before_teardown, "paint": paint}), flush=True)
    return complete


def self_test():
    assert renderer_role([b"chrome", b"--type=renderer"])
    assert renderer_role([b"chrome --type=renderer --lang=en"])
    assert not renderer_role([b"chrome --type=renderer-fake", b"prefix--type=renderer"])
    assert not renderer_role([b"chrome --type=renderer", b"--type=utility"])
    assert not renderer_role([b"chrome --type=utility"])
    assert list(ROLES) == ["control", "m93", "m92"]
    assert ROLE_LANES == {"control": ("http", "data"), "m93": ("data",), "m92": ("data",)}
    assert CONTROL[:2] == ("control", "159.0.8154.112")
    assert M93[:2] == ("m93", "93.0.4532.0")
    assert M92[:2] == ("m92", "92.0.4515.0")
    baseline = {(40, "1"): (True, False, 30), (41, "2"): (False, True, 41)}
    assert lane_is_quiet(baseline, dict(baseline), 50)
    assert lane_is_quiet(baseline, dict(baseline), None)
    assert lane_is_quiet(baseline, {**baseline, (50, "reused"): (False, False, 22)}, 50)
    assert not lane_is_quiet(baseline, {**baseline, (52, "old-session"): (False, False, 50)}, 50)
    assert not lane_is_quiet(baseline, {**baseline, (53, "detached"): (True, False, 53)}, 50)
    assert not lane_is_quiet(baseline, {**baseline, (41, "new-birth"): (False, True, 41)}, 50)
    assert not lane_is_quiet(baseline, {**baseline, (40, "new-birth"): (True, False, 30)}, 50)
    x0, y0 = 17, 19
    def fixture(px, py):
        if x0 <= px < x0 + 4 * TILE and y0 <= py < y0 + 2 * TILE:
            return COLORS[(py-y0) // TILE * 4 + (px-x0) // TILE]
        return 0
    assert pixel_pattern(fixture, 128, 90, COLORS)
    assert not pixel_pattern(fixture, 128, 90, COLORS[::-1])
    assert not pixel_pattern(lambda px, py: fixture(px, py) if py < y0 + TILE else 0, 128, 90, COLORS)
    assert not pixel_pattern(lambda px, py: COLORS[0], 128, 90, COLORS)
    for solid in (0, 0xffffff, *COLORS):
        assert not pixel_pattern(lambda px, py: solid, 800, 600, COLORS)
    assert capture_geometry(800, 600, 24, 24, 24, 1024, 768) is None
    assert capture_geometry(800, 600, 32, 24, 24, 1024, 768) == "depth-not-24"
    assert capture_geometry(1025, 600, 24, 24, 24, 1280, 768) == "size-out-of-bounds"
    assert capture_geometry(800, 600, 24, -1, 24, 1024, 768) == "outside-screen"
    assert capture_geometry(800, 600, 24, 24, 169, 1024, 768) == "outside-screen"
    inert_static_controls()
    print("Inert renderer, quiet-lane, PID birth, paint-oracle, and static fixture controls passed")


def inert_static_controls():
    from html.parser import HTMLParser

    nonce, title, colors, body = static_fixture("0123456789abcdef" * 2)
    assert nonce in title and len(set(colors)) == 8
    encoded = data_target(body).removeprefix("data:text/html;base64,")
    assert base64.b64decode(encoded, validate=True) == body

    class StaticHTML(HTMLParser):
        def __init__(self):
            super().__init__()
            self.tags, self.text = [], []

        def handle_starttag(self, tag, attrs):
            self.tags.append(tag)
            assert all(key not in ("src", "href") and not key.startswith("on") for key, _ in attrs)

        def handle_data(self, data):
            self.text.append(data)

    parsed = StaticHTML()
    parsed.feed(body.decode("ascii"))
    assert parsed.tags == ["meta", "meta", "title", "style", "div", *(["span"] * 4),
                           "div", *(["span"] * 4)]
    assert title in parsed.text and b"display:grid" not in body and b"script-src 'none'" in body
    gate = dict.fromkeys(("pageGet", "getExactVersion", "getOwnedSocket", "authorizedPageResponse"), True)
    assert input_admitted("http", gate)
    for key in gate:
        assert not input_admitted("http", dict(gate, **{key: False}))
    assert input_admitted("data", {})
    from unittest.mock import patch
    with patch.object(http.server, "ThreadingHTTPServer", side_effect=AssertionError("data created an HTTP listener")) as server:
        with navigation_target("data", body, nonce, None, threading.Event()) as target:
            assert target == data_target(body)
        server.assert_not_called()

def main():
    args = sys.argv[1:]
    if args == ["--self-test"]:
        self_test()
    elif len(args) == 3 and args[0] == "--stage" and args[1] in ROLES:
        stage(Path(args[2]).resolve(strict=True), ROLES[args[1]])
    elif len(args) == 4 and args[0] == "--isolated" and args[1] in ROLES:
        assert set(os.environ) <= {"HOME", "PATH", "LANG", "XAUTHORITY", "DISPLAY"}
        assert os.environ.get("DISPLAY") and os.environ.get("XAUTHORITY")
        refuse_egress(args[3])
        lab = Path(args[2]).resolve(strict=True)
        role = args[1]
        pin = ROLES[role]
        fixture = static_fixture(secrets.token_hex(16))
        for lane in ROLE_LANES[role]:
            if not probe(lab, pin, lane, fixture):
                raise SystemExit(role + " GUI witness did not qualify")
        print(role + " passed required X11 lanes", flush=True)
    else:
        raise SystemExit("expected closed fixture mode")


if __name__ == "__main__":
    main()
