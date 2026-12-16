from pathlib import Path
import os, re, subprocess, tempfile
doc = Path("docs/cli-guide.md").read_text(encoding="utf-8").split("### Try a fresh Chromium install", 1)[1]
fence = chr(96) * 3
setup = re.search("^" + fence + r"powershell\n([\s\S]*?)^" + fence + "$", doc, re.M).group(1)
cases = {"ok":["update","install"], "temp_fail":[], "temp_partial":[], "temp_blank":[],
         "update":["update"], "install":["update","install"]}
prefix = r"""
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
with tempfile.TemporaryDirectory(prefix="chvm fresh guide ") as test:
    tmp = Path(test)
    stub_dir = tmp / "stub bin"
    stub_dir.mkdir()
    (stub_dir / "npx.cmd").write_text(cmd, encoding="ascii")
    for case, calls in cases.items():
        logfile = tmp / ("calls-" + case + ".txt")
        script = tmp / "fresh.ps1"
        body = (prefix + "\ntry {\n" + setup + "\n} catch { Write-Output ('REFUSED: ' + $_.Exception.Message) }\n"
                + '\nWrite-Output ("AFTER|" + $env:CHVM_HOME)\nexit 0\n')
        script.write_text(body, encoding="utf-8")
        env = dict(os.environ, CASE=case, CALL_LOG=str(logfile), FIXTURE_ROOT=str(tmp),
                   TMP=str(tmp), TEMP=str(tmp), CHVM_HOME=str(tmp / "ordinary home"),
                   PATH=str(stub_dir) + os.pathsep + os.environ["PATH"])
        proc = subprocess.run(["pwsh", "-NoLogo", "-NoProfile", "-File", str(script)],
                              env=env, text=True, capture_output=True, timeout=30)
        assert proc.returncode == 0, (case, proc)
        assert "AFTER|" + env["CHVM_HOME"] in proc.stdout, (case, proc)
        assert ("REFUSED:" in proc.stdout) == (case != "ok"), (case, proc)
        got = logfile.read_text(encoding="ascii").splitlines() if logfile.exists() else []
        assert len(got) == len(calls), (case, got, proc)
        homes = set()
        for row, name in zip(got, calls):
            home, args = row.split("|", 1)
            homes.add(home)
            assert Path(home).parent.samefile(tmp) and Path(home).name.startswith("chvm-fresh-"), (case, row)
            exp = "--yes chvm@1.16.1 " + name
            assert args == exp + (" 1465706 --no-cache" if name == "install" else ""), (case, row)
        assert len(homes) == (1 if calls else 0), (case, got)
        print(f"PASS {case}: {len(calls)} mock npx calls")
