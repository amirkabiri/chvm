# Additional outbound blocks apply only to this disposable runner's exact test images.
param([Parameter(Mandatory)][ValidateSet('50','70')][string] $Milestone)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:RUNNER_ARCH -cne 'X64' -or $env:GITHUB_REPOSITORY -cne 'amirkabiri/chvm') {
  throw 'Only a disposable repository-owned Windows x64 Actions job may run this fixture.'
}
$root = [IO.Path]::GetFullPath($env:CHVM_WINDOWS_HISTORICAL_ROOT)
$runnerRoot = [IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\')
if ((Split-Path -Parent $root) -ne $runnerRoot -or
    (Split-Path -Leaf $root) -cnotmatch '^chvm-win-legacy-[0-9a-f]{32}$') {
  throw 'Unexpected staging root'
}
$observerPath = Join-Path $PSScriptRoot 'check-renderer-token.ps1'
$tokens = $null
$parseErrors = $null
$null = [System.Management.Automation.Language.Parser]::ParseFile($observerPath, [ref]$tokens, [ref]$parseErrors)
if (@($parseErrors).Count -ne 0) { throw 'The renderer observer did not parse; no browser was started.' }
$tree = Join-Path $root 'browser'
$testImages = @(
  Get-ChildItem -LiteralPath $tree -File -Recurse -Filter '*.exe' |
    ForEach-Object {
      if (($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
          -not $_.FullName.StartsWith($tree + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'A fixture executable is not in the verified staging tree.'
      }
      $_.FullName
    }
)
$image = Join-Path $tree 'chrome-win32\chrome.exe'
if ($testImages.Count -lt 1 -or $testImages.Count -gt 20 -or $testImages -notcontains $image) {
  throw 'Unexpected fixture executable set'
}
$profiles = @(Get-NetFirewallProfile -PolicyStore ActiveStore)
if ($profiles.Count -ne 3 -or @($profiles | Where-Object Enabled -ne 'True').Count -ne 0) {
  throw 'The stock runner firewall must already be enabled on every profile.'
}

# A stock curl binary is an inert control. The old browser is never pointed to a public destination.
$control = Join-Path $root 'network-control.exe'
Copy-Item -LiteralPath (Join-Path $env:SystemRoot 'System32\curl.exe') -Destination $control
$publicOrigin = 'storage.googleapis.com'
$address = @(Resolve-DnsName -Name $publicOrigin -Type A -ErrorAction Stop |
  Where-Object IPAddress | Select-Object -ExpandProperty IPAddress)[0]
if (-not $address -or ([Net.IPAddress]::Parse($address)).AddressFamily -ne 'InterNetwork' -or
    $address.StartsWith('127.')) { throw 'No reachable public IPv4 control was identified.' }
$controlUri = 'https://storage.googleapis.com/chromium-browser-snapshots/Win/378086/chrome-win32.zip?generation=1456541980243000'
$controlArgs = @('--silent','--output','NUL','--fail','--head','--max-time','8','--connect-timeout','5',
  '--noproxy','*','--resolve',($publicOrigin + ':443:' + $address),$controlUri)
& $control @controlArgs
if ($LASTEXITCODE -ne 0) { throw 'External inert control was not reachable before adding its deny rule.' }

# Ask stock Windows Firewall to block all remote addresses for the exact images.
# If this also blocks local loopback on the host, the inert loopback check aborts before browser launch.
$nonFixtureAddresses = @('Any')
$created = [Collections.Generic.List[string]]::new()
$browserStepStarted = $false
try {
  foreach ($program in @($control) + $testImages) {
    $name = 'ChvmHistoricalFixture-' + [Guid]::NewGuid().ToString('N')
    $created.Add($name)
    New-NetFirewallRule -Name $name -DisplayName $name -Program $program -Direction Outbound `
      -Action Block -Enabled True -Profile Any -RemoteAddress $nonFixtureAddresses | Out-Null
    $active = Get-NetFirewallRule -PolicyStore ActiveStore -Name $name
    if ($active.Enabled -ne 'True' -or $active.Direction -ne 'Outbound' -or
        $active.Action -ne 'Block' -or $active.PrimaryStatus -ne 'OK') {
      throw 'The fixture-specific outbound deny rule was not effective.'
    }
    $activePath = ($active | Get-NetFirewallApplicationFilter).Program
    if (-not [string]::Equals($program, $activePath, [StringComparison]::OrdinalIgnoreCase)) {
      throw 'The active outbound deny targets the wrong image.'
    }
    $activeAddresses = @(($active | Get-NetFirewallAddressFilter).RemoteAddress)
    if (@(Compare-Object -ReferenceObject $nonFixtureAddresses -DifferenceObject $activeAddresses).Count -ne 0) {
      throw 'The active outbound deny has unexpected address coverage.'
    }
  }

  & $control @controlArgs
  if ($LASTEXITCODE -notin @(7,28)) { throw 'The inert public control was not blocked during fixture containment.' }
  Write-Output 'Inert external IPv4 control: reachable before and blocked after applying the active fixture rules.'
  $env:CHVM_WINDOWS_HISTORICAL_CONTROL = $control
  $browserStepStarted = $true
  & node (Join-Path $PSScriptRoot 'check-render.mjs') $Milestone
  if ($LASTEXITCODE -ne 0) { throw 'Contained browser compatibility fixture did not qualify.' }
} finally {
  # If cleanup cannot verify that the owned images stopped, leave the deny in place
  # and let the disposable VM terminate. Never remove unrelated rules or kill by name.
  if ($browserStepStarted) {
    $stillRunning = @(Get-Process -ErrorAction Stop | Where-Object { $_.Path -and $testImages -contains $_.Path })
    foreach ($owned in $stillRunning) {
      Stop-Process -InputObject $owned -Force -ErrorAction Stop
    }
    if (@(Get-Process -ErrorAction Stop | Where-Object { $_.Path -and $testImages -contains $_.Path }).Count -ne 0) {
      throw 'An owned browser image is still running; leaving deny rules to VM teardown.'
    }
  }
  foreach ($name in $created) {
    $rule = Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue
    if ($rule) { Remove-NetFirewallRule -Name $name -ErrorAction Stop }
  }
}
