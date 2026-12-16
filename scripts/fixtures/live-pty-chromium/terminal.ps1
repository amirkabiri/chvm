$ErrorActionPreference = 'Stop'
$root = $env:CHVM_DEMO_STAGE
$summary = "inputRedirected=$([Console]::IsInputRedirected);outputRedirected=$([Console]::IsOutputRedirected)"
if ($root -and $env:GITHUB_ACTIONS -ceq 'true' -and $env:GITHUB_REPOSITORY -ceq 'amirkabiri/chvm' -and
    $env:GITHUB_HEAD_REF -ceq 'test/chvm-minimal-terminal-capture') {
  [IO.File]::WriteAllText((Join-Path $root 'shell-preflight.txt'), $summary)
}
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:GITHUB_REPOSITORY -cne 'amirkabiri/chvm' -or
    $env:GITHUB_HEAD_REF -cne 'test/chvm-minimal-terminal-capture' -or -not $root) { throw 'Expected owned live Windows ConPTY.' }
# Windows PowerShell can report the pseudo-console OS handles as redirected.
# Tie this exact PowerShell process to the bridge's CreateProcessW call with
# the native pseudoconsole attribute instead of guessing from managed flags.
$waitPid = [DateTime]::UtcNow.AddSeconds(3)
$pidProof = Join-Path $root 'owned-pty-child.pid'
$owned = $false
while ([DateTime]::UtcNow -lt $waitPid) {
  if ((Test-Path -LiteralPath $pidProof) -and
      [IO.File]::ReadAllText($pidProof) -ceq $PID.ToString([Globalization.CultureInfo]::InvariantCulture)) {
    $owned = $true
    break
  }
  Start-Sleep -Milliseconds 40
}
if (-not $owned) { throw 'The exact native ConPTY child identity did not match.' }
[IO.File]::WriteAllText((Join-Path $root 'shell-owned.ready'), 'ready')
function chvm {
  if ($args[0] -ceq 'open') {
    & node --require (Join-Path $root 'contained-observer.cjs') $env:CHVM_DEMO_CLI @args
  } else {
    & node $env:CHVM_DEMO_CLI @args
  }
  if ($LASTEXITCODE -ne 0) { throw 'Published chvm command failed.' }
}
function Await-CaptureGate([string]$name) {
  $until = [DateTime]::UtcNow.AddSeconds(25)
  while (-not (Test-Path -LiteralPath (Join-Path $root ('gate-' + $name)))) {
    if ([DateTime]::UtcNow -gt $until) { throw 'Viewer did not acknowledge the expected phase.' }
    Start-Sleep -Milliseconds 80
  }
}
Await-CaptureGate 'ls-start'
Write-Host '$ chvm ls' -ForegroundColor Cyan
chvm ls
Await-CaptureGate 'ls-end'

Write-Host '$ chvm install 138' -ForegroundColor Cyan
Await-CaptureGate 'install-end'
# The command receives EOF, not the unused ConPTY input handle. Its
# ordinary stdout/stderr still go directly to the real terminal.
$plain = [Diagnostics.ProcessStartInfo]::new((Get-Command node.exe -CommandType Application | Select-Object -First 1).Source)
$plain.UseShellExecute = $false
$plain.RedirectStandardInput = $true
$plain.Arguments = '"' + $env:CHVM_DEMO_CLI + '" install 138'
$installChild = [Diagnostics.Process]::Start($plain)
$installChild.StandardInput.Close()
[IO.File]::WriteAllText((Join-Path $root 'install-child-started'), 'yes')
if (-not $installChild.WaitForExit(115000)) { $installChild.Kill(); throw 'Plain install exceeded the recording window.' }
[IO.File]::WriteAllText((Join-Path $root 'install-child-status'), $installChild.ExitCode.ToString([Globalization.CultureInfo]::InvariantCulture))
if ($installChild.ExitCode -ne 0) { throw 'Plain install failed.' }
Await-CaptureGate 'progress-end'
[IO.File]::WriteAllText((Join-Path $root 'install-output-done'), 'done')
Await-CaptureGate 'next-list'
# The real completion message contains a runner-local path. Start a clean
# terminal view for the installed table rather than republishing that path.
$esc = [char]27
[Console]::Write("$esc[2J$esc[3J$esc[H")
Write-Host '$ chvm ls' -ForegroundColor Cyan
chvm ls
Await-CaptureGate 'installed-end'
[IO.File]::WriteAllText((Join-Path $root 'install.ready'), 'done')

$until = [DateTime]::UtcNow.AddSeconds(110)
while (-not (Test-Path -LiteralPath (Join-Path $root 'open.ready'))) {
  if ([DateTime]::UtcNow -gt $until) { throw 'Owned browser containment phase did not become ready.' }
  Start-Sleep -Milliseconds 120
}
Write-Host '$ chvm open 138' -ForegroundColor Cyan
chvm open 138
[IO.File]::WriteAllText((Join-Path $root 'open.done'), 'done')
Await-CaptureGate 'open-end'
