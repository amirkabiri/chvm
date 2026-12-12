#!/usr/bin/env python3
"""Exercise a verified Mozilla Firefox archive against an isolated synthetic page."""

import argparse
import hashlib
import http.server
import io
import json
import os
from pathlib import Path
import platform
import re
import secrets
import signal
import socket
import struct
import subprocess
import tempfile
import threading
import time

from PIL import Image

ARCHIVE_CHECKSUMS = {
    "140.0esr": "275b6a15b61553469d18cf5ec9d3571e2e82c1e661702a83a695f13b94d80543",
    "153.8.0esr": "a252c83e79b5520d452c6d49917c4ab3482ba9f35f856477b6c545efc5c493ac",
    "153.9.0esr": "59d3245692ab4522bac50a8fe06d55e5783f95fe0bae9416bc93b113d3d8bc99",
}
PAGE_SIZE = (256, 192)
TARGET_COLOR = (42, 202, 121)
BACKGROUND_COLOR = (17, 51, 85)
PNG_END = b"\x00\x00\x00\x00IEND\xaeB\x60\x82"


# Literal arguments keep the old browser's parse-time fallback observable.
# A custom property here could defer validation until computed-value time.
CONTRAST_SWATCHES = """
<style>
.swatch { position:absolute; top:104px; width:42px; height:32px; color:inherit }
.swatches { color:magenta }
.swatch b { position:absolute; top:8px; left:8px; width:25px; height:8px; background:currentColor }
.dark { background:black }
.light { background:white }
.dark.fallback { color:white }
.light.fallback { color:black }
.dark { color:contrast-color(black) }
.light { color:contrast-color(white) }
.dark.fallback { color:contrast-color(black) }
.light.fallback { color:contrast-color(white) }
</style>
<div class="swatches" aria-hidden="true">
  <div class="swatch dark" style="left:0"><b></b></div>
  <div class="swatch light" style="left:50px"><b></b></div>
  <div class="swatch dark fallback" style="left:100px"><b></b></div>
  <div class="swatch light fallback" style="left:150px"><b></b></div>
</div>
"""


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def contrast_evidence(pixels, version):
    black, white, inherited = (0, 0, 0), (255, 255, 255), (255, 0, 255)
    modern = (inherited, inherited) if version == "140.0esr" else (white, black)
    observed = {}
    for name, x, background, foreground in (
        ("dark_modern", 10, black, modern[0]),
        ("light_modern", 60, white, modern[1]),
        ("dark_fallback", 110, black, white),
        ("light_fallback", 160, white, black),
    ):
        bg, fg = pixels.getpixel((x, 130)), pixels.getpixel((x, 114))
        require((bg, fg) == (background, foreground),
                f"Unexpected contrast swatch {name}: background {bg}, foreground {fg}")
        observed[name] = {"background": bg, "foreground": fg}
    return observed


def process_status(pid):
    fields = {}
    for line in (Path("/proc") / str(pid) / "status").read_text().splitlines():
        key, _, value = line.partition(":")
        fields[key] = value.strip()
    return fields


def content_sandbox_evidence(browser_pid, baseline_filters):
    """Record an additional content-process seccomp filter, not merely VM defaults."""
    processes = {}
    for entry in Path("/proc").iterdir():
        if entry.name.isdecimal():
            try:
                fields = process_status(entry.name)
                processes[int(entry.name)] = fields
            except (OSError, UnicodeError):
                # Short-lived processes can exit while procfs is being read.
                continue
    for pid, fields in processes.items():
        if not fields.get("Name", "").startswith(("Web Content", "Isolated Web")):
            continue
        if fields.get("Seccomp") != "2" or fields.get("NoNewPrivs") != "1":
            continue
        if int(fields.get("Seccomp_filters", "0")) <= baseline_filters:
            continue
        if fields.get("Uid", "").split()[:1] != [str(os.geteuid())]:
            continue
        ancestor = pid
        seen = set()
        while ancestor in processes and ancestor not in seen:
            if ancestor == browser_pid:
                return {
                    "process_name": fields["Name"],
                    "seccomp_mode": 2,
                    "no_new_privileges": True,
                    "content_seccomp_filters": int(fields["Seccomp_filters"]),
                    "harness_seccomp_filters": baseline_filters,
                }
            seen.add(ancestor)
            ancestor = int(processes[ancestor].get("PPid", "0"))
    return None


def identity(binary):
    with binary.open("rb") as stream:
        header = stream.read(20)
    # ELF class 2 = 64-bit, byte order 1 = little-endian, machine 62 = x86-64.
    require(len(header) == 20 and header[:6] == b"\x7fELF\x02\x01", "Expected ELF64 LE")
    require(struct.unpack_from("<H", header, 18)[0] == 62, "Expected an x86-64 ELF")


def run_capture(args, env):
    proc = subprocess.Popen(
        args, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, start_new_session=True,
    )
    try:
        output, _ = proc.communicate(timeout=15)
        require(proc.returncode == 0, output)
        return output.strip()
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        proc.communicate(timeout=5)
        raise


def render(binary, work, version, check_contrast):
    profile = work / "profile"
    home = work / "home"
    runtime = work / "runtime"
    for directory in (profile, home, runtime):
        directory.mkdir(mode=0o700)
    env = {"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8", "HOME": str(home),
           "XDG_RUNTIME_DIR": str(runtime)}
    reported_version = run_capture([str(binary), "--version"], env)
    require(re.search(r"(?m)^Mozilla Firefox " + re.escape(version) + r"$", reported_version),
            "Unexpected Firefox version output: " + reported_version)
    baseline = int(process_status(os.getpid())["Seccomp_filters"])
    nonce = secrets.token_urlsafe(24)
    fixture_path = "/fixture/" + nonce
    proof_path = "/proof/" + nonce
    body = f"""<!doctype html>
<meta charset="utf-8"><title>chvm local Firefox smoke</title>
<style>html,body{{margin:0;background:#113355}}#target{{width:192px;height:96px;background:#2aca79}}</style>
<div id="target"></div>
{CONTRAST_SWATCHES if check_contrast else ""}
<script>
const box = document.querySelector('#target').getBoundingClientRect();
if (box.width === 192 && box.height === 96) {{
  const marker = document.createElement('img');
  marker.width = marker.height = 1;
  marker.style.position = 'absolute';
  marker.style.bottom = marker.style.left = '0';
  document.body.appendChild(marker);
  marker.src = '{proof_path}';
}}
</script>""".encode()
    marker_body = b'<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'
    evidence = {}
    active = {}
    browser_started = threading.Event()

    class FixtureHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def respond(self, payload, mime):
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Security-Policy",
                             "default-src 'none'; style-src 'unsafe-inline'; "
                             "script-src 'unsafe-inline'; img-src 'self'")
            self.end_headers()
            self.wfile.write(payload)

        def do_GET(self):
            if self.path == fixture_path:
                evidence["fixture_http_loaded"] = True
                self.respond(body, "text/html; charset=utf-8")
                return
            if self.path != proof_path:
                self.send_error(404)
                return
            if not browser_started.wait(5):
                self.send_error(503)
                return
            evidence["layout"] = "192x96 CSS pixels verified"
            evidence["sandbox"] = content_sandbox_evidence(active["pid"], baseline)
            self.respond(marker_body, "image/svg+xml")

    screenshot = work / "fixture.png"
    log = work / "firefox.log"
    with (http.server.ThreadingHTTPServer(("127.0.0.1", 0), FixtureHandler) as server,
          log.open("w", encoding="utf-8") as output_file):
        server_thread = threading.Thread(target=server.serve_forever, daemon=True)
        server_thread.start()
        url = f"http://127.0.0.1:{server.server_port}{fixture_path}"
        # Firefox 131+ ignores --no-remote. The fixture uses a fresh private
        # profile and verifies its own child process inside a loopback-only namespace.
        proc = subprocess.Popen(
            [str(binary), "--profile", str(profile), "--headless",
             "--window-size", f"{PAGE_SIZE[0]},{PAGE_SIZE[1]}", "--screenshot",
             str(screenshot), url],
            env=env, stdout=output_file, stderr=subprocess.STDOUT, start_new_session=True,
        )
        active["pid"] = proc.pid
        browser_started.set()
        png = None
        try:
            deadline = time.monotonic() + 60
            while time.monotonic() < deadline:
                if evidence.get("layout") and evidence.get("sandbox") and screenshot.is_file():
                    data = screenshot.read_bytes()
                    if data.endswith(PNG_END):
                        png = data
                        break
                if proc.poll() is not None:
                    break
                time.sleep(0.10)
            output = log.read_text(encoding="utf-8", errors="replace")[-3000:]
            require(png is not None,
                    f"No complete authenticated fixture render (fixture state: {evidence}; "
                    f"PNG present: {screenshot.is_file()}; launch status: {proc.poll()}).\n" + output)
            # This test is about proof of render, not about Firefox shutdown. Archived
            # headless builds may finish writing a valid PNG but stay alive when offline.
            try:
                require(proc.wait(timeout=3) == 0, "Firefox reported a failed launch:\n" + output)
                shutdown = "browser exited normally"
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(proc.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
                try:
                    proc.wait(timeout=4)
                    shutdown = "harness terminated Firefox after render"
                except subprocess.TimeoutExpired:
                    shutdown = "harness killed Firefox after render"
        finally:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            proc.wait(timeout=5)
            server.shutdown()
            server_thread.join()
    with Image.open(io.BytesIO(png)) as image:
        require(image.format == "PNG" and image.size == PAGE_SIZE,
                f"Unexpected screenshot format or dimensions: {image.format} {image.size}")
        pixels = image.convert("RGB")
        require(pixels.getpixel((8, 8)) == TARGET_COLOR, "Wrong target fill color")
        require(pixels.getpixel((220, 120)) == BACKGROUND_COLOR, "Wrong page background")
        if check_contrast:
            evidence["contrast_color_pixels"] = contrast_evidence(pixels, version)
    return {"reported_version": reported_version, "screenshot_pixels": list(PAGE_SIZE),
            "screenshot_sha256": hashlib.sha256(png).hexdigest(),
            "browser_shutdown": shutdown, **evidence}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("firefox", type=Path)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--managed-by-chvm", action="store_true", help="Label a validated chvm install")
    parser.add_argument("--version", choices=ARCHIVE_CHECKSUMS, default="140.0esr")
    parser.add_argument("--check-contrast-color", action="store_true",
                        help="Check four contrast-color CSS swatches in the same screenshot")
    args = parser.parse_args()
    archive_sha256 = ARCHIVE_CHECKSUMS[args.version]
    require(platform.system() == "Linux" and platform.machine() == "x86_64",
            "This smoke test is only for the Linux x86-64 host target")
    require(os.geteuid() != 0, "Never run Firefox as root")
    require({name for _, name in socket.if_nameindex()} == {"lo"},
            "Refusing to launch: run inside a loopback-only network namespace")
    with args.archive.open("rb") as stream:
        digest = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    require(digest.hexdigest() == archive_sha256, "Archive SHA-256 did not match the Mozilla pin")
    binary = args.firefox.resolve(strict=True)
    identity(binary)
    with tempfile.TemporaryDirectory(prefix="chvm-firefox-loopback-") as directory:
        report = render(binary, Path(directory), args.version, args.check_contrast_color)
    print(json.dumps({
        "browser": "Firefox ESR", "artifact": f"firefox-{args.version}.tar.xz", "sha256": archive_sha256,
        "host": platform.platform(), "host_arch": platform.machine(), "native": True,
        "network": "loopback-only namespace", "uid": os.geteuid(),
        "managed_by_chvm": args.managed_by_chvm, **report,
    }, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
