#!/usr/bin/env python3
"""Run stock Mozilla Firefox under geckodriver against a disposable HTTP fixture."""

import argparse
from contextlib import contextmanager
import hashlib
import http.server
import json
import os
from pathlib import Path
import platform
import re
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from urllib.request import build_opener, ProxyHandler, Request

from firefox_linux_loopback import content_sandbox_evidence, identity, process_status, require, run_capture

DRIVER_VERSION = "0.37.1"
BROWSER_VERSION = "140.0esr"
ORIGIN = "http://127.0.0.1:4444"
ELEMENT = "element-6066-11e4-a52e-4f735466cecf"
OPENER = build_opener(ProxyHandler({}))
PAGE = b"""<!doctype html><meta charset="utf-8"><title>chvm Firefox WebDriver</title>
<style>button {width:137px; height:48px; box-sizing:border-box}</style>
<button id="check">Check fixture</button><output id="result">not clicked</output>
<canvas id="canvas" width="1" height="1"></canvas>
<script>
const canvas = document.querySelector('#canvas').getContext('2d');
document.querySelector('#check').addEventListener('click', () => {
  canvas.fillStyle='#2aca79'; canvas.fillRect(0, 0, 1, 1);
  document.querySelector('#result').textContent='clicked';
});
</script>"""


class Fixture(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        if self.path != "/":
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(PAGE)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy",
                         "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'")
        self.end_headers()
        self.wfile.write(PAGE)


def webdriver(method, path, data=None, timeout=20):
    payload = None if data is None else json.dumps(data).encode()
    request = Request(ORIGIN + path, data=payload, method=method,
                      headers={"Content-Type": "application/json; charset=utf-8"})
    with OPENER.open(request, timeout=timeout) as response:
        return json.load(response)["value"]


def until(action, timeout, message):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = action()
        if value:
            return value
        time.sleep(.10)
    raise RuntimeError(message)


@contextmanager
def driver_process(driver, profile_root, env, log):
    with log.open("wb") as output:
        process = subprocess.Popen(
            [str(driver), "--host", "127.0.0.1", "--port", "4444",
             "--profile-root", str(profile_root)],
            env=env, start_new_session=True, stdout=output, stderr=subprocess.STDOUT,
        )
        try:
            yield process
        finally:
            for sig in (signal.SIGTERM, signal.SIGKILL):
                try:
                    os.killpg(process.pid, sig)
                except ProcessLookupError:
                    break
                try:
                    process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    continue
            process.wait(timeout=5)


def verified_process_image(pid, browser):
    """Check the live image against the fresh, authenticated Mozilla install."""
    proc_exe = Path("/proc") / str(pid) / "exe"
    image = proc_exe.resolve(strict=True)
    image_name = re.sub(r"[^a-zA-Z0-9_.-]", "?", image.name)[:64]
    # Mozilla's launcher may replace itself with firefox-bin from the same
    # archive directory. Do not accept system binaries, other directories,
    # symlink aliases, or another basename from the managed directory.
    allowed = (browser, browser.with_name("firefox-bin"))
    require(image in allowed, f"Unexpected WebDriver process image basename: {image_name}")
    require(not image.is_symlink() and image.is_file(), "Managed process image is not a regular file")
    identity(image)
    with proc_exe.open("rb") as live_file, image.open("rb") as expected_file:
        live_stat, expected_stat = os.fstat(live_file.fileno()), os.fstat(expected_file.fileno())
        require((live_stat.st_dev, live_stat.st_ino) == (expected_stat.st_dev, expected_stat.st_ino),
                "Running process image does not match the validated managed path inode")
        live_digest = hashlib.sha256(live_file.read()).hexdigest()
        require(live_digest == hashlib.sha256(expected_file.read()).hexdigest(),
                "Running process image bytes differ from the managed file")
    return {"managed_image": image_name, "managed_image_sha256": live_digest}


def smoke(driver, browser, work):
    home, runtime, profiles = (work / name for name in ("home", "runtime", "profiles"))
    for directory in (home, runtime, profiles):
        directory.mkdir(mode=0o700)
    env = {"HOME": str(home), "PATH": "/usr/bin:/bin", "LANG": "C.UTF-8",
           "XDG_RUNTIME_DIR": str(runtime)}
    require(run_capture([str(driver), "--version"], env).startswith(f"geckodriver {DRIVER_VERSION} "),
            "Unexpected geckodriver version")
    require(run_capture([str(browser), "--version"], env).splitlines()[-1] ==
            "Mozilla Firefox " + BROWSER_VERSION, "Unexpected managed Firefox release")
    filters = int(process_status(os.getpid())["Seccomp_filters"])
    log = work / "driver.log"
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with driver_process(driver, profiles, env, log) as process:
                def driver_ready():
                    require(process.poll() is None, "geckodriver exited before becoming ready")
                    try:
                        return webdriver("GET", "/status", timeout=2).get("ready")
                    except (OSError, TimeoutError):
                        return False

                until(driver_ready, 12, "geckodriver ready timeout")
                session = webdriver("POST", "/session", {"capabilities": {"alwaysMatch": {
                    "browserName": "firefox", "acceptInsecureCerts": False,
                    "moz:firefoxOptions": {"binary": str(browser), "args": ["-headless"]},
                }}}, timeout=65)
                session_path = "/session/" + session["sessionId"]
                try:
                    caps = session["capabilities"]
                    require(caps.get("browserName") == "firefox" and
                            caps.get("browserVersion") in ("140.0", BROWSER_VERSION) and
                            caps.get("acceptInsecureCerts") is False, "Unexpected WebDriver capabilities")
                    pid = int(caps["moz:processID"])
                    process_image = verified_process_image(pid, browser)
                    profile = Path(caps["moz:profile"]).resolve(strict=True)
                    require(profile.is_relative_to(profiles), "Session did not use its disposable profile")
                    webdriver("POST", session_path + "/url",
                              {"url": f"http://127.0.0.1:{server.server_port}/"})
                    button = webdriver("POST", session_path + "/element",
                                       {"using": "css selector", "value": "#check"})[ELEMENT]
                    webdriver("POST", session_path + f"/element/{button}/click", {})
                    result = webdriver("POST", session_path + "/execute/sync", {"args": [], "script": """
                        return [document.querySelector('#result').textContent,
                            document.querySelector('#check').getBoundingClientRect().width,
                            Array.from(document.querySelector('#canvas').getContext('2d').getImageData(0,0,1,1).data)];
                    """})
                    require(result == ["clicked", 137, [42, 202, 121, 255]],
                            f"Unexpected fixture result: {result!r}")
                    print(json.dumps({"stage": "webdriver_fixture", "driver": DRIVER_VERSION,
                                      "reported_version": caps["browserVersion"], "release": BROWSER_VERSION,
                                      "layout_width": result[1], "canvas_rgba": result[2],
                                      "loopback_click": True, "managed_binary_match": True,
                                      **process_image}), flush=True)
                    evidence = until(lambda: content_sandbox_evidence(pid, filters), 8,
                                     "No managed Firefox web-content descendant with the required seccomp evidence")
                    print(json.dumps({"stage": "sandbox_evidence", **evidence,
                                      "network": "loopback-only namespace"}), flush=True)
                finally:
                    failing = sys.exc_info()[0] is not None
                    try:
                        webdriver("DELETE", session_path, timeout=8)
                    except OSError:
                        if not failing:
                            raise
        finally:
            server.shutdown()
            thread.join()
            if log.is_file():
                output = log.read_text(errors="replace")
                # Keep process-layer limits distinct from the observed content evidence.
                print(json.dumps({"stage": "driver_diagnostics",
                                  "reported_namespace_denial": any(
                                      "EPERM" in line and any(w in line.lower() for w in ("clone", "unshare", "namespace"))
                                      for line in output.splitlines())}), flush=True)
                if sys.exc_info()[0] is not None:
                    print(output[-4000:], flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("driver", type=Path)
    parser.add_argument("firefox", type=Path)
    args = parser.parse_args()
    require(platform.system() == "Linux" and platform.machine() == "x86_64" and os.geteuid() != 0,
            "Requires Linux x86-64 and non-root operation")
    require({name for _, name in socket.if_nameindex()} == {"lo"}, "Requires loopback-only networking")
    driver, firefox = (path.resolve(strict=True) for path in (args.driver, args.firefox))
    for target in (driver, firefox):
        identity(target)
    with tempfile.TemporaryDirectory(prefix="chvm Firefox WebDriver ") as work:
        smoke(driver, firefox, Path(work))


if __name__ == "__main__":
    main()
