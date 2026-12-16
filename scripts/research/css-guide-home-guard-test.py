from pathlib import Path
import os, re, subprocess, tempfile

doc = Path("docs/compatibility-color-mix.md").read_text(encoding="utf-8")
setup, launch = re.findall(r"^`{3}powershell\n([\s\S]*?)^`{3}$", doc, re.M)

cases = {
    "ok": ["update", "install", "which", "open"],
    "ok_m138": ["update", "install", "which", "open"],
    "temp_fail": [], "temp_partial": [], "temp_blank": [],
    "update": ["update"], "install": ["update", "install"],
    "which": ["update", "install", "which"], "new_shell": [],
    "wrong_rev": ["update", "install", "which"],
    "missing_home": ["update", "install", "which"],
}

prefix = r"""
$cssHome = $env:FIXTURE_ROOT
$cssRevision = '1048383'
function New-Item {
    [CmdletBinding()]
    param([string]$ItemType, [string]$Path)
    if ($env:CASE -eq 'temp_fail') { throw 'Mock directory creation failed.' }
    if ($env:CASE -eq 'temp_partial') {
        [pscustomobject]@{ FullName = $env:FIXTURE_ROOT }
        throw 'Mock directory creation failed after output.'
    }
    if ($env:CASE -eq 'temp_blank') {
        [pscustomobject]@{ FullName = '' }
        return
    }
    Microsoft.PowerShell.Management\New-Item -ItemType $ItemType -Path $Path -ErrorAction Stop
}
"""
cmd = r"""@echo off
>>"%CALL_LOG%" echo %CHVM_HOME%^|%*
for %%v in (%*) do if /i "%%v"=="%CASE%" exit /b 9
exit /b 0
"""
with tempfile.TemporaryDirectory(prefix="chvm guide test ") as test:
    tmp = Path(test)
    stub_dir = tmp / "stub bin"
    stub_dir.mkdir()
    (stub_dir / "npx.cmd").write_text(cmd, encoding="ascii")
    for case, calls in cases.items():
        revision = "1465706" if case == "ok_m138" else "1048383"
        logfile = tmp / ("calls-" + case + ".txt")
        script = tmp / "isolated.ps1"
        head = ("Remove-Variable cssHome,cssRevision,BROWSER_REVISION -ErrorAction SilentlyContinue"
                if case == "new_shell" else setup.replace("$BROWSER_REVISION = '1048383'", f"$BROWSER_REVISION = '{revision}'"))
        extra = ("$BROWSER_REVISION = '1465706'" if case == "wrong_rev" else
                "$cssHome = Join-Path $env:FIXTURE_ROOT 'missing directory'" if case == "missing_home" else "")
        body = (prefix + "\ntry {\n" + head + "\n} catch { Write-Output ('SETUP_REFUSED: ' + $_.Exception.Message) }\n" + extra
                + "\ntry {\n" + launch + "\n} catch { Write-Output ('OPEN_REFUSED: ' + $_.Exception.Message) }\n"
                + '\nWrite-Output ("AFTER|" + $env:CHVM_HOME)\nexit 0\n')
        script.write_text(body, encoding="utf-8")
        env = dict(os.environ, CASE=case, CALL_LOG=str(logfile), FIXTURE_ROOT=str(tmp),
                   TMP=str(tmp), TEMP=str(tmp), CHVM_HOME=str(tmp / "ordinary home"),
                   PATH=str(stub_dir) + os.pathsep + os.environ["PATH"])
        proc = subprocess.run(["pwsh", "-NoLogo", "-NoProfile", "-File", str(script)],
                              env=env, text=True, capture_output=True, timeout=30)
        assert proc.returncode == 0, (case, proc)
        assert "AFTER|" + env["CHVM_HOME"] in proc.stdout, (case, proc)
        assert ("OPEN_REFUSED" in proc.stdout) == ("open" not in calls), (case, proc)
        assert ("SETUP_REFUSED" in proc.stdout) == (case in {"temp_fail","temp_partial","temp_blank","update","install","which"}), (case,proc)
        got = logfile.read_text(encoding="ascii").splitlines() if logfile.exists() else []
        assert len(got) == len(calls), (case, got, proc)
        used = set()
        for row, name in zip(got, calls):
            home, args = row.split("|", 1)
            used.add(home)
            assert Path(home).parent.samefile(tmp) and Path(home).name.startswith("chvm-css-"), (case, row)
            exp = ("--offline " if name == "open" else "") + "--yes chvm@1.16.1 " + name
            assert args == exp + (" " + revision if name != "update" else ""), (case, row)
        assert len(used) == (1 if calls else 0), (case, got)
        print(f"PASS {case}: {len(calls)} mock npx calls")
