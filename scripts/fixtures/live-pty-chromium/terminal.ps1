$ErrorActionPreference = 'Stop'
$root = $env:CHVM_DEMO_STAGE
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:GITHUB_REPOSITORY -cne 'amirkabiri/chvm' -or
    $env:GITHUB_HEAD_REF -cne 'test/readme-live-pty-chromium' -or -not $root -or
    [Console]::IsInputRedirected -or [Console]::IsOutputRedirected) { throw 'Expected owned live Windows ConPTY.' }
function chvm {
  if ($args[0] -ceq 'open') {
    & node --require (Join-Path $root 'contained-observer.cjs') $env:CHVM_DEMO_CLI @args
  } else {
    & node $env:CHVM_DEMO_CLI @args
  }
  if ($LASTEXITCODE -ne 0) { throw 'Published chvm command failed.' }
}
Write-Host '$ chvm ls' -ForegroundColor Cyan
chvm ls
Start-Sleep -Milliseconds 2600

Write-Host '$ chvm install 138 --quiet' -ForegroundColor Cyan
# Quiet mode leaves the disposable native installation path off the screen.
Start-Sleep -Milliseconds 1800
chvm install 138 --quiet

Write-Host '$ chvm ls' -ForegroundColor Cyan
chvm ls
Start-Sleep -Milliseconds 2700
[IO.File]::WriteAllText((Join-Path $root 'install.ready'), 'done')

$until = [DateTime]::UtcNow.AddSeconds(110)
while (-not (Test-Path -LiteralPath (Join-Path $root 'open.ready'))) {
  if ([DateTime]::UtcNow -gt $until) { throw 'Owned browser containment phase did not become ready.' }
  Start-Sleep -Milliseconds 120
}
Write-Host '$ chvm open 138' -ForegroundColor Cyan
chvm open 138
[IO.File]::WriteAllText((Join-Path $root 'open.done'), 'done')
Start-Sleep -Milliseconds 2600
