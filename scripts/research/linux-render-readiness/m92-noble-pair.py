#!/usr/bin/env python3
"""First-party archive and sandboxed local-content evidence; not a chvm install."""

import hashlib
import errno
import socket
import http.server
import json
import os
from pathlib import Path
import re
import secrets
import signal
import stat
import subprocess
import sys
import tempfile
import threading
import time
import zipfile

PINS = {
    "92": (882387, 1620867776197269, 145327010,
           "b713c7c06b9048f83ea981468fe161fcfa2f03302d4b5fe102984cde39b47a10",
           "92.0.4506.0"),
}


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def stage(root, pin):
    revision, generation, length, digest, _ = pin
    archive = root / "archive.zip"
    subprocess.run([
        "/usr/bin/curl", "--fail", "--silent", "--show-error", "--proto", "=https",
        "--max-time", "120", "--max-filesize", str(length), "--output", str(archive),
        ("https://storage.googleapis.com/chromium-browser-snapshots/"
         f"Linux_x64/{revision}/chrome-linux.zip?generation={generation}"),
    ], check=True)
    require(archive.stat().st_size == length, "Unexpected archive size")
    h = hashlib.sha256()
    with archive.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(chunk)
    require(h.hexdigest() == digest, "Unexpected archive SHA-256")

    unpacked = root / "unpacked"
    unpacked.mkdir(mode=0o700)
    with zipfile.ZipFile(archive) as z:
        entries = z.infolist()
        require(len(entries) <= 512 and sum(i.file_size for i in entries) <= 415_000_000,
                "Unexpected archive expansion")
        paths = set()
        for entry in entries:
            parts = entry.filename.rstrip("/").split("/")
            mode = entry.external_attr >> 16
            kind = stat.S_IFDIR if entry.is_dir() else stat.S_IFREG
            require(parts[0] == "chrome-linux" and not any(p in ("", ".", "..") for p in parts)
                    and "\\" not in entry.filename and stat.S_IFMT(mode) == kind,
                    "Unexpected archive member")
            key = tuple(parts)
            require(key not in paths, "Duplicate archive member")
            paths.add(key)
        z.extractall(unpacked)
        for entry in entries:
            if not entry.is_dir():
                mode = entry.external_attr >> 16
                (unpacked / entry.filename).chmod(0o700 if (mode & 0o111) else 0o600)

    binary = unpacked / "chrome-linux/chrome"
    with binary.open("rb") as stream:
        header = stream.read(20)
    require(header.startswith(b"\x7fELF\x02\x01") and header[18:20] == b"\x3e\x00",
            "Browser archive does not contain an x86-64 little-endian ELF")
    print(f"Verified archive r{revision} generation {generation} and native ELF", flush=True)


def status(pid):
    try:
        with Path(f"/proc/{pid}/status").open() as stream:
            return dict(line.strip().split(":", 1) for line in stream if ":" in line)
    except (OSError, ValueError):
        return {}


def renderer_is_sandboxed(browser, binary):
    broker = status(browser.pid)
    if "Seccomp_filters" not in broker:
        return False
    for member in Path("/proc").iterdir():
        if not member.name.isdecimal():
            continue
        try:
            cmdline = (member / "cmdline").read_bytes().split(b"\0")
            if cmdline[0] != os.fsencode(binary) or b"--type=renderer" not in cmdline:
                continue
            fields = status(member.name)
            same_uid = fields.get("Uid", "").split()[:1] == [str(os.getuid())]
            if not same_uid or fields.get("NoNewPrivs", "").strip() != "1":
                continue
            if fields.get("Seccomp", "").strip() != "2" or "Seccomp_filters" not in fields:
                continue
            parent = int(fields["PPid"])
            for _ in range(16):
                if parent == browser.pid:
                    if int(fields["Seccomp_filters"]) > int(broker["Seccomp_filters"]):
                        return True
                    break
                if parent <= 1:
                    break
                parent = int(status(parent).get("PPid", "0"))
        except (OSError, KeyError, ValueError):
            continue  # An unrelated or exiting process is not evidence.
    return False


def probe(root, pin, host_net, case):
    require(os.getuid() != 0, "Browser probe must be unprivileged")
    require(os.readlink("/proc/self/ns/net") != host_net, "Network namespace was not separated")
    interfaces = json.loads(subprocess.check_output(["/usr/sbin/ip", "-j", "link", "show"]))
    require([item["ifname"] for item in interfaces] == ["lo"]
            and "UP" in interfaces[0]["flags"], "Network namespace is not loopback-only")
    for family, flag, endpoint in ((socket.AF_INET, "-4", ("203.0.113.1", 9)),
                                    (socket.AF_INET6, "-6", ("2001:db8::1", 9, 0, 0))):
        routes = json.loads(subprocess.check_output(["/usr/sbin/ip", "-j", flag, "route", "show", "table", "all"]))
        require(all(route.get("dev") == "lo" and route.get("dst") != "default" for route in routes),
                "Unexpected non-loopback route")
        try:
            with socket.socket(family, socket.SOCK_STREAM) as probe_socket:
                probe_socket.settimeout(2)
                probe_socket.connect(endpoint)
            raise RuntimeError("Unexpected non-loopback reachability")
        except OSError as failure:
            require(failure.errno in {errno.ENETUNREACH, errno.EHOSTUNREACH, errno.EAFNOSUPPORT, errno.EADDRNOTAVAIL},
                    "No explicit non-loopback route denial")
    print("Isolated non-root loopback: IPv4 and IPv6 routes denied", flush=True)

    require(case in {"legacy", "control"}, "Unknown fixture case")
    expected = pin[4]
    if case == "control":
        binary = Path("/opt/google/chrome/chrome").resolve(strict=True)
    else:
        binary = root / "unpacked/chrome-linux/chrome"
    version = subprocess.run(
        [str(binary), "--version"], capture_output=True, text=True, errors="replace", timeout=12)
    if version.returncode:
        detail = version.stderr[-1500:].replace(str(root), "<scratch>")
        raise RuntimeError(f"Version probe exit {version.returncode}: {detail}")
    if case == "control":
        match = re.search(r"(?<!\d)(\d+(?:\.\d+){3})(?![\d.])", version.stdout)
        require(match is not None and int(match[1].split(".")[0]) > 100,
                "Runner-provided positive-control Chrome is missing or unexpected")
        expected = match[1]
        ua_marker = "Chrome/" + expected.split(".")[0] + "."
    else:
        require(re.search(r"(?<!\d)" + re.escape(expected) + r"(?![\d.])", version.stdout),
                "Unexpected browser version")
        ua_marker = f"Chrome/{expected}"
    print(f"Actual {case} executable reports {expected}", flush=True)

    marker = secrets.token_hex(16)
    result = threading.Event()
    requested = threading.Event()
    reported = set()
    html = f"""<!doctype html>
<meta charset="utf-8"><title>Local Chromium fixture</title>
<div id="fixture" style="width:137px;height:52px;background:#1262ad">Local fixture</div>
<script>
function report(stage) {{
  var request = new XMLHttpRequest();
  request.open('GET', '/marker/{marker}/' + stage, true);
  request.send();
}}
report('script');
var node = document.getElementById('fixture');
if (node.getBoundingClientRect().width === 137) report('layout');
if (navigator.userAgent.indexOf('{ua_marker}') >= 0) report('identity');
requestAnimationFrame(function () {{
  requestAnimationFrame(function () {{
    if (node.getBoundingClientRect().width === 137 &&
        navigator.userAgent.indexOf('{ua_marker}') >= 0) report('frames');
  }});
}});
</script>""".encode()

    class Fixture(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/start":
                requested.set()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(html)))
                self.end_headers()
                self.wfile.write(html)
                return
            prefix = f"/marker/{marker}/"
            stage = self.path.removeprefix(prefix)
            if (self.path != stage and requested.is_set()
                    and stage in {"script", "layout", "identity", "frames"}):
                reported.add(stage)
                if reported == {"script", "layout", "identity", "frames"}:
                    result.set()
                self.send_response(204)
            else:
                self.send_response(404)
            self.end_headers()

        def log_message(self, *_):
            pass

    profile = root / "fresh-profile"
    profile.mkdir(mode=0o700)
    server = http.server.HTTPServer(("127.0.0.1", 0), Fixture)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    browser = None
    with tempfile.TemporaryFile() as slot, (root / "browser.stderr").open("wb") as stderr:
        xvfb = subprocess.Popen(
            ["/usr/bin/Xvfb", "-displayfd", str(slot.fileno()), "-nolisten", "tcp",
             "-screen", "0", "1024x768x24"],
            pass_fds=(slot.fileno(),), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            deadline = time.monotonic() + 8
            display = ""
            while time.monotonic() < deadline and xvfb.poll() is None:
                slot.seek(0)
                display = slot.read().decode("ascii").strip()
                if display:
                    break
                time.sleep(0.05)
            require(display.isdecimal() and xvfb.poll() is None, "Xvfb could not start")

            browser = subprocess.Popen([
                str(binary), "--no-first-run", "--no-default-browser-check",
                f"--user-data-dir={profile}", f"http://127.0.0.1:{server.server_port}/start",
            ], cwd=root, env={**os.environ, "DISPLAY": f":{display}"},
                stdout=subprocess.DEVNULL, stderr=stderr, start_new_session=True)
            deadline = time.monotonic() + 25
            while time.monotonic() < deadline and browser.poll() is None:
                if result.is_set() and renderer_is_sandboxed(browser, binary):
                    print("Local page measured 137 px after two frames; a same-broker renderer "
                          "had NoNewPrivs and an additional seccomp filter.", flush=True)
                    return
                time.sleep(0.15)
            with (root / "browser.stderr").open("rb") as log:
                log.seek(max(0, os.fstat(log.fileno()).st_size - 1800))
                diagnostic = log.read(1800).decode("utf-8", errors="replace").replace(str(root), "<scratch>")
            sandbox_seen = renderer_is_sandboxed(browser, binary)
            raise RuntimeError(f"Browser did not qualify: exit={browser.poll()} "
                               f"requested={requested.is_set()} markers={sorted(reported)} "
                               f"sandbox_observed={sandbox_seen}: {diagnostic}")
        finally:
            if browser is not None and browser.poll() is None:
                os.killpg(browser.pid, signal.SIGTERM)
                try:
                    browser.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    os.killpg(browser.pid, signal.SIGKILL)
                    browser.wait(timeout=4)
            if xvfb.poll() is None:
                xvfb.terminate()
                try:
                    xvfb.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    xvfb.kill()
                    xvfb.wait(timeout=3)
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    os.umask(0o077)
    if sys.argv[1] == "stage" and len(sys.argv) == 4:
        stage(Path(sys.argv[3]).resolve(strict=True), PINS[sys.argv[2]])
    elif sys.argv[1] == "probe" and len(sys.argv) == 6:
        probe(Path(sys.argv[3]).resolve(strict=True), PINS[sys.argv[2]], sys.argv[4], sys.argv[5])
    else:
        raise SystemExit("Expected stage MILESTONE CASE_DIR or probe MILESTONE CASE_DIR HOST_NET CASE")
