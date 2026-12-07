"""Inspect the exact pinned Windows Firefox ESR artifact without executing it."""

import base64
import hashlib
import json
import os
import platform
import struct
import subprocess
import tempfile
import threading
import zlib
from pathlib import Path

URL = ("https://archive.mozilla.org/pub/firefox/releases/153.8.0esr/"
       "win64/en-US/Firefox%20Setup%20153.8.0esr.exe")
INSTALLER_SIZE = 90_339_552
INSTALLER_SHA = "a32e94b7f43447cf76527fc27fad966c34d869e48095ea9b24462beb0b605eb8"
PAYLOAD_START, PAYLOAD_SIZE = 131_665, 90_194_172
BROWSER_SIZE = 743_040
BROWSER_SHA = "f251ed3d7feb9b6d66e8fd4993c7dc143ff393e01d5968e4b3ec7409edd335df"

SIGNATURE_COMMAND = r"""
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$phase = 'PATH'
try {
  if (-not (Test-Path -LiteralPath $env:CHVM_STATIC_SIGNATURE_FILE -PathType Leaf)) {
    Write-Output 'CHVM_SIG:MISSING_INPUT_FILE'
    exit 1
  }
  $phase = 'MODULE'
  $command = Get-Command -Name 'Microsoft.PowerShell.Security\Get-AuthenticodeSignature' -ErrorAction Stop
  $phase = 'CMDLET'
  $result = & $command -LiteralPath $env:CHVM_STATIC_SIGNATURE_FILE
  $status = [string] $result.Status
  if ($status -ne 'Valid') {
    if ($status -notmatch '^[A-Za-z]+$') { $status = 'Unknown' }
    Write-Output ('CHVM_SIG:NOT_VALID:' + $status)
    exit 1
  }
  $phase = 'SIGNER'
  if ($result.SignatureType -ne 'Authenticode' -or -not $result.SignerCertificate -or
      $result.SignerCertificate.GetNameInfo('SimpleName', $false) -cne 'Mozilla Corporation') {
    Write-Output 'CHVM_SIG:UNEXPECTED_SIGNER_OR_TYPE'
    exit 1
  }
  Write-Output 'CHVM_SIG:VALID_MOZILLA_AUTHENTICODE'
} catch {
  $kind = [string] $_.CategoryInfo.Category
  if ($kind -notmatch '^[A-Za-z]+$') { $kind = 'Unknown' }
  Write-Output ('CHVM_SIG:EXCEPTION:' + $phase + ':' + $kind)
  exit 1
}
"""


def need(condition, msg):
    if not condition:
        raise ValueError(msg)


def stamp(data, size, digest, label):
    need(len(data) == size and hashlib.sha256(data).hexdigest() == digest,
         f"Unexpected {label} length or SHA-256.")


def carve(data):
    stamp(data, INSTALLER_SIZE, INSTALLER_SHA, "installer")
    body = data[PAYLOAD_START:PAYLOAD_START + PAYLOAD_SIZE]
    need(body[:6] == b"7z\xbc\xaf'\x1c", "Expected the pinned archive header.")
    crc, offset, size, next_crc = struct.unpack_from("<IQQI", body, 8)
    need(32 + offset + size == len(body) and zlib.crc32(body[12:32]) == crc
         and zlib.crc32(body[32 + offset:]) == next_crc, "Unexpected 7z header bounds or CRC.")
    return body


def check_browser(data):
    stamp(data, BROWSER_SIZE, BROWSER_SHA, "browser")
    offset = struct.unpack_from("<I", data, 60)[0]
    need(data[:2] == b"MZ" and data[offset:offset + 6] == b"PE\0\0\x64\x86",
         "Expected the native AMD64 browser PE header.")


def bounded_member(tar, payload):
    # -O streams a single literal member. The archive never controls a disk path.
    with subprocess.Popen(
        [str(tar), "-xOf", str(payload), "--", "core/firefox.exe"],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
    ) as process:
        timer = threading.Timer(45, process.kill)
        timer.start()
        try:
            data = process.stdout.read(BROWSER_SIZE + 1)
            need(len(data) == BROWSER_SIZE and process.wait(timeout=5) == 0,
                 "The fixed browser member could not be read by stock tar.")
            return data
        finally:
            timer.cancel()
            if process.poll() is None:
                process.kill()
            timer.join()


def signature_status(output, error, exit_code):
    # Windows PowerShell may emit auxiliary text or records. Consume only the
    # structured marker; don't copy arbitrary subprocess output into CI logs.
    lines = output[:8192].decode("ascii", errors="replace").splitlines()
    tokens = [line.removeprefix("CHVM_SIG:") for line in lines if line.startswith("CHVM_SIG:")]
    if len(tokens) == 1:
        token = tokens[0]
        if token == "VALID_MOZILLA_AUTHENTICODE" and exit_code == 0:
            return True, token
        if token in {
            "NOT_VALID:NotSigned", "NOT_VALID:HashMismatch", "NOT_VALID:NotTrusted",
            "NOT_VALID:UnknownError", "NOT_VALID:NotSupportedFileFormat",
            "NOT_VALID:Incompatible", "NOT_VALID:Unknown", "UNEXPECTED_SIGNER_OR_TYPE",
            "MISSING_INPUT_FILE",
        }:
            return False, token
        parts = token.split(":")
        if len(parts) == 3 and parts[0] == "EXCEPTION" and parts[1] in {"PATH", "MODULE", "CMDLET", "SIGNER"}:
            kind = parts[2] if parts[2] in {
                "AuthenticationError", "InvalidArgument", "InvalidOperation", "InvalidData",
                "ObjectNotFound", "PermissionDenied", "ResourceUnavailable", "SecurityError",
                "NotImplemented", "NotSpecified", "OpenError", "MetadataError", "SyntaxError",
            } else "Unknown"
            return False, f"{parts[1]} exception ({kind})"
    return False, f"unclassified (exit {exit_code}, {len(output)} stdout bytes, {len(error)} stderr bytes)"


def signed(shell, path, label):
    # This child is Windows PowerShell 5.1, reached through Python from pwsh.
    # Stop the parent's PowerShell 7 module path leaking through the intermediary.
    env = {key: value for key, value in os.environ.items()
           if key.upper() != "PSMODULEPATH"}
    env["CHVM_STATIC_SIGNATURE_FILE"] = str(path)
    command = base64.b64encode(SIGNATURE_COMMAND.encode("utf-16-le")).decode("ascii")
    result = subprocess.run(
        [str(shell), "-NoLogo", "-NoProfile", "-NonInteractive",
         "-OutputFormat", "Text", "-EncodedCommand", command],
        stdin=subprocess.DEVNULL, capture_output=True, env=env, timeout=60, check=False,
    )
    ok, status = signature_status(result.stdout, result.stderr, result.returncode)
    need(ok, f"{label} Authenticode verification failed: {status}")
    return status


def main():
    need(platform.system() == "Windows" and platform.machine().lower() == "amd64",
         "Run only on a disposable Windows AMD64 host.")
    system = Path(os.environ["SystemRoot"]) / "System32"
    shell = system / "WindowsPowerShell/v1.0/powershell.exe"
    tar = system / "tar.exe"
    curl = system / "curl.exe"
    need(all(x.is_file() for x in (shell, tar, curl)), "Required stock Windows tools are absent.")
    with tempfile.TemporaryDirectory(prefix="chvm-firefox-static-", dir=os.environ["RUNNER_TEMP"]) as directory:
        root = Path(directory).resolve(strict=True)
        installer = root / "installer.exe"
        download = subprocess.run(
            [str(curl), "--proto", "=https", "--fail", "--silent",
             "--show-error", "--max-time", "100", "--max-filesize", str(INSTALLER_SIZE),
             "--output", str(installer), URL],
            stdin=subprocess.DEVNULL, capture_output=True, timeout=110, check=False,
        )
        need(download.returncode == 0 and installer.is_file()
             and installer.stat().st_size == INSTALLER_SIZE, "Pinned HTTPS transfer failed.")
        body = carve(installer.read_bytes())
        wrapper_signature = signed(shell, installer, "Installer")
        payload = root / "payload.7z"
        with payload.open("xb") as file:
            file.write(body)
        binary = bounded_member(tar, payload)
        check_browser(binary)
        browser = root / "firefox.exe"
        with browser.open("xb") as file:
            file.write(binary)
        browser_signature = signed(shell, browser, "Browser")
    print(json.dumps({
        "release": "153.8.0esr", "installerSha256": INSTALLER_SHA,
        "browserSha256": BROWSER_SHA, "browserPeArchitecture": "AMD64",
        "wrapperSignature": wrapper_signature, "browserSignature": browser_signature,
        "hostWindows": platform.version(), "browserExecuted": False, "installerExecuted": False,
    }))


if __name__ == "__main__":
    main()
