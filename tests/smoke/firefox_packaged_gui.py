#!/usr/bin/env python3
"""Observe exact packaged chvm GUI dispatch on a private X11 display."""
import hashlib
import http.server
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import subprocess
import sys
import threading
import time

from firefox_linux_loopback import content_sandbox_evidence, process_status, require
from firefox_profile_coexistence import owns_peer, peer_inode, verified_executables

PIN = "153.9.0esr"
PROVIDER = "firefox-mozilla"
ARCHIVE_SHA256 = "59d3245692ab4522bac50a8fe06d55e5783f95fe0bae9416bc93b113d3d8bc99"


def run(*args):
    return subprocess.run(args, check=True, text=True, capture_output=True, timeout=15).stdout.strip()


def wait_for(check, label):
    stop = time.monotonic() + 35
    while time.monotonic() < stop:
        if result := check():
            return result
        time.sleep(0.15)
    raise RuntimeError(label)


def main():
    require(os.geteuid() != 0 and set(name for _, name in socket.if_nameindex()) == {"lo"},
            "Refusing GUI launch outside a non-root loopback-only namespace")
    require(len(sys.argv) == 3 and bool(os.environ.get("DISPLAY")), "Expected packaged CLI and private X11 display")
    cli, archive = sys.argv[1:]
    with open(archive, "rb") as stream:
        require(hashlib.file_digest(stream, "sha256").hexdigest() == ARCHIVE_SHA256, "Wrong archive")
    args = (PIN, "--provider", PROVIDER)
    info = json.loads(run(cli, "which", *args, "--json"))
    require(info["versionLabel"] == PIN and info["buildId"] == "20261202012535", "Wrong managed build")
    browser = Path(info["executablePath"])
    approved = verified_executables(browser, archive)
    profiles = browser.parents[2] / "launch-profiles"
    baseline = int(process_status(os.getpid())["Seccomp_filters"])
    processes = {}
    evidence = set()
    observed = {}

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            path = self.path.split("/")
            if len(path) != 3 or path[1] not in ("local", "rendered") or path[2] not in processes:
                self.send_error(404)
                return
            kind, token = path[1:]
            pid, _profile, _window = processes[token]
            if kind == "local":
                observed.setdefault(token, {})["page"] = True
                body = (f'<title>{token}</title><div style="width:42px" id="sample">Firefox</div>'
                        f'<script>if(document.getElementById("sample").offsetWidth===42){{'
                        f'let i=new Image;i.src="/rendered/{token}";document.body.append(i);}}</script>').encode()
                content_type = "text/html; charset=utf-8"
            else:
                inode = peer_inode(self.client_address[1], self.server.server_port)
                owned_socket = owns_peer(pid, inode)
                sandbox = bool(content_sandbox_evidence(pid, baseline))
                observed.setdefault(token, {}).update(marker=True, socketSeen=bool(inode and inode != "0"),
                                                       ownedSocket=owned_socket, contentSandbox=sandbox)
                if not owned_socket or not sandbox:
                    self.send_error(409)
                    return
                evidence.add(token)
                body = b"<svg xmlns='http://www.w3.org/2000/svg'/>"
                content_type = "image/svg+xml"
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    def windows(pid):
        result = subprocess.run(["xdotool", "search", "--all", "--onlyvisible", "--pid", str(pid),
                                 "--class", "firefox"],
                                text=True, capture_output=True, timeout=5)
        return result.stdout.split() if result.returncode == 0 else []

    def still_owned(pid, profile):
        try:
            proc = Path("/proc") / str(pid)
            exe = proc / "exe"
            st = exe.stat()
            return (os.getpgid(pid) == pid and proc.stat().st_uid == os.getuid()
                    and os.fsencode(profile) in (proc / "cmdline").read_bytes().split(b"\0")
                    and approved.get(exe.resolve(strict=True)) == (st.st_dev, st.st_ino))
        except OSError:
            return False

    def find_pid(profile):
        for proc in Path("/proc").iterdir():
            if proc.name.isdecimal() and still_owned(int(proc.name), profile):
                return int(proc.name)
        return None

    def launch(server):
        previous = set(profiles.iterdir()) if profiles.is_dir() else set()
        require(run(cli, "open", *args) == "Firefox " + PIN + " launch dispatched.", "Wrong dispatch result")
        new = set(profiles.iterdir()) - previous
        require(len(new) == 1, "Expected a distinct new profile")
        profile = new.pop()
        stat = profile.lstat()
        require(profile.is_dir() and not profile.is_symlink() and stat.st_uid == os.getuid()
                and (stat.st_mode & 0o7777) == 0o700, "Expected a private real profile")
        pid = wait_for(lambda: find_pid(profile), "No exact new Firefox process")
        token = "chvm-gui-" + secrets.token_hex(8)
        processes[token] = (pid, profile, None)
        window = wait_for(lambda: next(iter(windows(pid)), None), "No visible Firefox window")
        require(run("xdotool", "getwindowpid", window) == str(pid), "Window PID mismatch")
        processes[token] = (pid, profile, window)
        def navigate():
            run("xdotool", "windowactivate", "--sync", window)
            require(run("xdotool", "getactivewindow") == window, "Firefox window never received focus")
            run("xdotool", "key", "--clearmodifiers", "ctrl+l")
            run("xdotool", "type", "--clearmodifiers", "--delay", "15",
                f"http://127.0.0.1:{server.server_port}/local/{token}")
            run("xdotool", "key", "Return")

        try:
            navigate()
            # First launch may map a window before its normal UI accepts keys.
            for _ in range(50):
                if observed.get(token, {}).get("page", False):
                    break
                time.sleep(0.1)
            else:
                navigate()
            wait_for(lambda: token in evidence, "No process-owned sandboxed loopback render")
        except (RuntimeError, subprocess.SubprocessError):
            print(json.dumps({"launchNumber": len(processes), "ownedProcess": still_owned(pid, profile),
                              "visibleWindow": window in windows(pid), "sandboxNow": bool(content_sandbox_evidence(pid, baseline)),
                              "requestEvidence": observed.get(token, {})}), flush=True)
            raise
        require(still_owned(pid, profile) and token in run("xdotool", "getwindowname", window),
                "Local page title not in the exact Firefox window")
        print(json.dumps({"verifiedWindow": len(processes), "sandboxedLoopbackRender": True}), flush=True)
        return pid, profile, window

    def normal_close(instance):
        pid, profile, window = instance
        require(still_owned(pid, profile) and run("xdotool", "getwindowpid", window) == str(pid),
                "Refusing to close an unowned Firefox window")
        # Send the normal window-manager close request, not an X client kill
        # or a shortcut that depends on Firefox's current toolbar focus.
        owned_windows = windows(pid)
        require(window in owned_windows, "The verified Firefox window is no longer visible")
        for owned in owned_windows:
            require(run("xdotool", "getwindowpid", owned) == str(pid), "Unexpected window owner")
            run("wmctrl", "-ic", hex(int(owned)))
        try:
            wait_for(lambda: not still_owned(pid, profile), "Firefox did not close normally")
        except RuntimeError:
            print(json.dumps({"closeRequestSent": True, "ownedWindowsRemaining": len(windows(pid)),
                              "ownedProcess": still_owned(pid, profile)}), flush=True)
            raise

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            first = launch(server)
            second = launch(server)
            require(first[0] != second[0] and first[1] != second[1] and still_owned(*first[:2]),
                    "The second launch replaced the first")
            normal_close(second)
            normal_close(first)
            require(first[1].is_dir() and second[1].is_dir(), "The launcher deleted an old profile")
            third = launch(server)
            require(third[1] not in (first[1], second[1]), "The third launch reused an old profile")
            normal_close(third)
            require(third[1].is_dir(), "The third profile did not persist")
            print(json.dumps({"version": PIN, "visibleInstances": 2, "freshProfiles": 3, "sandboxedRenders": 3,
                              "normalCloses": 3, "reopenedSameVerifiedInstall": True}))
        finally:
            for pid, profile, _window in processes.values():
                if still_owned(pid, profile):
                    os.killpg(pid, signal.SIGTERM)
            server.shutdown()
            thread.join(timeout=5)


if __name__ == "__main__":
    main()
