# CI only. Add outbound denies for exact images on a disposable runner.
param(
  [Parameter(Mandatory)][string] $Tarball,
  [Parameter(Mandatory)][string] $Version,
  [Parameter(Mandatory)][string] $Integrity
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:RUNNER_ARCH -cne 'X64' -or $env:GITHUB_REPOSITORY -cne 'amirkabiri/chvm' -or
    $env:GITHUB_EVENT_NAME -cne 'pull_request' -or
    $env:SystemRoot -ine 'C:\Windows') {
  throw 'Only a disposable repo-owned Windows x64 Actions pull request may run the preview.'
}
$file = Get-Item -LiteralPath $Tarball
if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    $Integrity -cnotmatch '^sha512-[A-Za-z0-9+/]{86}==$') {
  throw 'Expected one exact packed preview and its SHA-512 integrity.'
}
$hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA512).Hash
if (('sha512-' + [Convert]::ToBase64String([Convert]::FromHexString($hash))) -cne $Integrity) {
  throw 'Preview package did not match the packed integrity.'
}

$localAppData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
if (!$localAppData -or !(Test-Path -LiteralPath $localAppData -PathType Container)) { throw 'Expected stock LocalAppData.' }
$env:CHVM_WINDOWS_M70_LOCAL_APP_DATA = $localAppData
$root = Join-Path $localAppData ('chvm-win-legacy-' + [Guid]::NewGuid().ToString('N'))
$consumer = Join-Path $root 'offline consumer'
$chvmTestHome = Join-Path $root 'browser home'
$env:CHVM_WINDOWS_HISTORICAL_ROOT = $root
$env:CHVM_HOME = $chvmTestHome
$env:CHVM_ERROR_REPORTING = '0'
$env:CHVM_DISABLE_UPDATE_CHECK = '1'
$env:CHVM_WINDOWS_HISTORICAL_PREVIEW = '1'
$env:NODE_OPTIONS = $null
$env:NO_COLOR = '1'
$env:npm_config_cache = Join-Path $root 'npm cache'
$null = New-Item -ItemType Directory -Path $consumer,$chvmTestHome
$readyForCleanup = $false
try {
  Set-Content -LiteralPath (Join-Path $consumer 'package.json') -Encoding utf8NoBOM -Value '{"private":true}'
  Push-Location $consumer
  try {
    & npm install --offline --ignore-scripts --no-audit --no-fund --no-save --no-package-lock $file.FullName | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Offline preview package install failed.' }
  } finally { Pop-Location }
  $package = Join-Path $consumer 'node_modules\chvm'
  $manifest = Get-Content -LiteralPath (Join-Path $package 'package.json') -Raw | ConvertFrom-Json
  if ($manifest.name -cne 'chvm' -or $manifest.version -cne $Version -or
      @('dist/cli.cjs','./dist/cli.cjs') -cnotcontains $manifest.bin.chvm) {
    throw 'Preview package manifest did not match.'
  }
  $bin = Join-Path $package 'dist\cli.cjs'
  $env:CHVM_WINDOWS_M70_CLI = $bin
  $env:CHVM_WINDOWS_M70_VERSION = $Version
  # This is the only managed download; no browser starts here.
  & node $bin install 587811
  if ($LASTEXITCODE -ne 0) { throw 'Could not install the exact reviewed browser.' }
  $selection = (& node $bin which 587811 --json) | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0 -or $selection.provider -cne 'chromium-snapshot' -or
      $selection.versionLabel -cne '70.0.3538.0' -or $selection.revision -cne '587811') {
    throw 'Could not resolve the exact reviewed browser receipt.'
  }
  $tree = Join-Path $chvmTestHome 'installs\70.0.3538.0'
  $image = Join-Path $tree 'chrome.exe'
  if ($selection.executablePath -ine $image -or
      (Get-FileHash -LiteralPath $image -Algorithm SHA256).Hash.ToLowerInvariant() -cne
        '1417e4856342a6a2510a3a00a19758499a5416a20d23d2205fbc0d4b4f2a8674') {
    throw 'Managed executable identity mismatch.'
  }
  # Source is the exact generation/length/CRC32C/SHA-256 checked installer.
  # Print only public object-relative names, sizes and hashes; never host paths.
  $snapshotFiles = @(Get-ChildItem -LiteralPath $tree -File -Recurse -Force)
  if ($snapshotFiles.Count -lt 2 -or $snapshotFiles.Count -gt 200) { throw 'Unexpected exact ZIP inventory length.' }
  foreach ($entry in $snapshotFiles) {
    if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        -not $entry.FullName.StartsWith($tree + '\',[StringComparison]::OrdinalIgnoreCase)) {
      throw 'Unexpected installed inventory path.'
    }
    $name = [IO.Path]::GetRelativePath($tree,$entry.FullName).Replace('\','/')
    if ($name -cnotmatch '^[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*  $observerPath = Join-Path $PSScriptRoot 'check-renderer-token.ps1'
  $tokens = $null
  $parseErrors = $null
  $null = [System.Management.Automation.Language.Parser]::ParseFile($observerPath, [ref]$tokens, [ref]$parseErrors)
  if (@($parseErrors).Count -ne 0) { throw 'The renderer observer did not parse; no browser was started.' }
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
  $controlUri = 'https://storage.googleapis.com/chromium-browser-snapshots/Win_x64/587811/chrome-win32.zip?generation=1535669834391189'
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
    & node (Join-Path $PSScriptRoot 'observe-packed.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Contained managed launch fixture did not qualify.' }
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
  $readyForCleanup = $true
} finally {
  # When a fixture fails, retain the disposable scratch and no proof is claimed.
  if ($readyForCleanup) { Remove-Item -LiteralPath $root -Recurse -Force }
}
) { throw 'Unexpected installed inventory filename.' }
    $sha256 = (Get-FileHash -LiteralPath $entry.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    Write-Output ('Reviewed Windows M70 bundle entry: ' + $name + '|' + $entry.Length + '|' + $sha256)
  }
  $env:CHVM_WINDOWS_M70_EXE = $image
  $observerPath = Join-Path $PSScriptRoot 'check-renderer-token.ps1'
  $tokens = $null
  $parseErrors = $null
  $null = [System.Management.Automation.Language.Parser]::ParseFile($observerPath, [ref]$tokens, [ref]$parseErrors)
  if (@($parseErrors).Count -ne 0) { throw 'The renderer observer did not parse; no browser was started.' }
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
  $controlUri = 'https://storage.googleapis.com/chromium-browser-snapshots/Win_x64/587811/chrome-win32.zip?generation=1535669834391189'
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
    & node (Join-Path $PSScriptRoot 'observe-packed.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Contained managed launch fixture did not qualify.' }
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
  $readyForCleanup = $true
} finally {
  # When a fixture fails, retain the disposable scratch and no proof is claimed.
  if ($readyForCleanup) { Remove-Item -LiteralPath $root -Recurse -Force }
}
