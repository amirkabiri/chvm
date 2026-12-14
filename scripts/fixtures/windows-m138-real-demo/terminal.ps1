$ErrorActionPreference = 'Stop'
$root = $env:CHVM_DEMO_STAGE
$title = $env:CHVM_DEMO_TITLE
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:GITHUB_REPOSITORY -cne 'amirkabiri/chvm' -or
    $env:GITHUB_HEAD_REF -cne 'test/readme-live-terminal-138' -or $title -cnotmatch '^chvm demo [a-f0-9]{32}$') { throw 'Not the owned demo.' }
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class DemoConsole {
    [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
}
'@
$Host.UI.RawUI.WindowTitle = $title
$window = [DemoConsole]::GetConsoleWindow()
if ($window -eq [IntPtr]::Zero) { throw 'No real console window.' }
[IO.File]::WriteAllText((Join-Path $root 'console.hwnd'), $window.ToInt64().ToString([Globalization.CultureInfo]::InvariantCulture))
$Host.UI.RawUI.BackgroundColor = 'Black'
$Host.UI.RawUI.ForegroundColor = 'White'
Clear-Host
function Watch-Command([string]$stage, [string]$hint) {
  Write-Host ('PS> chvm ' + $hint) -ForegroundColor Cyan
  [IO.File]::WriteAllText((Join-Path $root ('shot-' + $stage)), 'record')
  Start-Sleep -Milliseconds 1100
}
function Run-Chvm([string[]]$chvmArgs) {
  # The published CLI receives the literal arguments. Scrub the only known
  # staging directory prefix in terminal output before it reaches the screen.
  & node $env:CHVM_DEMO_CLI @chvmArgs 2>&1 | ForEach-Object { ([string]$_).Replace($root,'<demo>') } | Out-Host
  if ($LASTEXITCODE -ne 0) { throw 'Published CLI command failed.' }
}
Watch-Command 'ls' 'ls'
Run-Chvm @('ls')
Start-Sleep -Milliseconds 1800
[IO.File]::WriteAllText((Join-Path $root 'done-ls'), 'done')
Watch-Command 'install' 'install 138'
[IO.File]::WriteAllText((Join-Path $root 'done-install'), 'done')
Run-Chvm @('install','138')
[IO.File]::WriteAllText((Join-Path $root 'shot-installed'), 'record')
Start-Sleep -Milliseconds 1700
[IO.File]::WriteAllText((Join-Path $root 'done-installed'), 'done')
[IO.File]::WriteAllText((Join-Path $root 'install.ready'), 'done')
$until = [DateTime]::UtcNow.AddMinutes(2)
$preload = Join-Path $root 'contained-observer.cjs'
while (-not (Test-Path -LiteralPath (Join-Path $root 'open.ready'))) {
  if ([DateTime]::UtcNow -gt $until) { throw 'Containment guard not ready.' }
  Start-Sleep -Milliseconds 120
}
Watch-Command 'open' 'open 138'
& node --require $preload $env:CHVM_DEMO_CLI open 138 2>&1 | ForEach-Object { ([string]$_).Replace($root,'<demo>') } | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'Published CLI launch failed.' }
[IO.File]::WriteAllText((Join-Path $root 'open.done'), 'done')
Start-Sleep -Milliseconds 2500
[IO.File]::WriteAllText((Join-Path $root 'done-open'), 'done')
