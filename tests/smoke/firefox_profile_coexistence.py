#!/usr/bin/env python3
"""Observe two fixture-owned headless Firefox processes in one network namespace."""
import configparser
import http.server
import json
import os
from pathlib import Path
import platform
import secrets
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time

from firefox_linux_loopback import content_sandbox_evidence, identity, process_status, require, run_capture

LOOPBACK = "0100007F"


def peer_inode(client_port, server_port):
    local = f"{LOOPBACK}:{client_port:04X}"
    remote = f"{LOOPBACK}:{server_port:04X}"
    for line in Path("/proc/net/tcp").read_text().splitlines()[1:]:
        fields = line.split()
        if fields[1:4] == [local, remote, "01"]:
            return fields[9]
    return None


def owns_peer(group, inode):
    if not inode or inode == "0":
        return False
    wanted = f"socket:[{inode}]"
    for entry in Path("/proc").iterdir():
        if not entry.name.isdecimal():
            continue
        try:
            if os.getpgid(int(entry.name)) != group:
                continue
            for fd in (entry / "fd").iterdir():
                try:
                    if os.readlink(fd) == wanted:
                        return True
                except OSError:
                    continue
        except OSError:
            continue
    return False


def main():
    require(len(sys.argv) == 3, "Expected the managed Firefox path and build ID")
    require(platform.system() == "Linux" and platform.machine() == "x86_64",
            "This is a Linux x64 test")
    require(os.geteuid() != 0 and {name for _, name in socket.if_nameindex()} == {"lo"},
            "Refusing to start outside a non-root loopback-only namespace")
    browser = Path(sys.argv[1]).resolve(strict=True)
    identity(browser)
    ini = configparser.ConfigParser()
    ini.read(browser.parent / "application.ini")
    require(sys.argv[2] == "20261202012535" and ini["App"]["BuildID"] == sys.argv[2],
            "Wrong installed Firefox build")
    baseline = int(process_status(os.getpid())["Seccomp_filters"])
    active, evidence, observed = {}, {}, {}
    lock = threading.Lock()

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            parts = self.path.split("/")
            if len(parts) != 3 or parts[1] not in ("page", "rendered"):
                self.send_error(404)
                return
            kind, token = parts[1:]
            with lock:
                expected = active.get(token)
            if expected is None:
                self.send_error(404)
                return
            proc, profile = expected
            if kind == "page":
                with lock:
                    observed[token] = {"pageRequested": True}
                body = (f'<meta charset="utf-8"><div id="sample" style="width:42px">Firefox</div>'
                        f'<script>if(document.querySelector("#sample").offsetWidth===42){{'
                        f'const marker = document.createElement("img");'
                        f'marker.src="/rendered/{token}";document.body.appendChild(marker);}}</script>').encode()
            else:
                inode = peer_inode(self.client_address[1], self.server.server_port)
                try:
                    cmd = (Path("/proc") / str(proc.pid) / "cmdline").read_bytes().split(b"\0")
                    executable = (Path("/proc") / str(proc.pid) / "exe").resolve(strict=True)
                except OSError:
                    executable, cmd = None, []
                sandbox = content_sandbox_evidence(proc.pid, baseline)
                checks = {
                    "attemptedRenderProof": True,
                    "live": proc.poll() is None,
                    "expectedExecutable": executable == browser,
                    "expectedProfileArg": os.fsencode(profile) in cmd,
                    "clientSocketSeen": bool(inode and inode != "0"),
                    "clientSocketOwned": owns_peer(proc.pid, inode),
                    "contentSandbox": bool(sandbox),
                }
                with lock:
                    observed.setdefault(token, {}).update(checks)
                    if all(checks.values()):
                        evidence[token] = True
                if not all(checks.values()):
                    self.send_error(409)
                    return
                body = b'<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8" if kind == "page" else "image/svg+xml")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

    with tempfile.TemporaryDirectory(prefix="chvm-firefox-coexistence-") as directory:
        root = Path(directory)
        home, runtime = root / "home", root / "runtime"
        home.mkdir(mode=0o700)
        runtime.mkdir(mode=0o700)
        env = {"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8", "HOME": str(home),
               "XDG_RUNTIME_DIR": str(runtime)}
        version_output = run_capture([str(browser), "--version"], env)
        require("Mozilla Firefox 153.9.0esr" in version_output.splitlines(),
                "Expected an exact Firefox ESR version line")
        processes = []
        with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                for name in ("first", "second"):
                    profile = root / name
                    profile.mkdir(mode=0o700)
                    token = secrets.token_urlsafe(24)
                    # Publish the PID and profile before allowing the HTTP handler to look them up.
                    with lock, (root / (name + ".log")).open("wb") as log:
                        proc = subprocess.Popen(
                            [str(browser), "--profile", str(profile), "--headless",
                             f"http://127.0.0.1:{server.server_port}/page/{token}"],
                            env=env, stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
                        )
                        processes.append(proc)
                        active[token] = (proc, profile)
                    deadline = time.monotonic() + 30
                    while time.monotonic() < deadline and not evidence.get(token):
                        require(all(process.poll() is None for process in processes),
                                "Expected separate live Firefox processes")
                        time.sleep(0.05)
                    require(evidence.get(token), f"No process-bound render marker for {name} profile: "
                            + json.dumps(observed.get(token, {}), sort_keys=True))
                require(len({proc.pid for proc in processes}) == 2 and
                        all(proc.poll() is None for proc in processes),
                        "Both fixture Firefox processes must remain live")
                print(json.dumps({"version": "153.9.0esr", "buildId": sys.argv[2],
                                  "distinctProfiles": 2, "liveProcesses": 2,
                                  "markersTiedToOwnedSockets": 2, "sandboxVerified": True,
                                  "surface": "headless fixture, not chvm open"}))
            finally:
                for proc in processes:
                    try:
                        os.killpg(proc.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                for proc in processes:
                    proc.wait(timeout=5)
                server.shutdown()
                thread.join()


if __name__ == "__main__":
    main()
