param(
  [Parameter(Mandatory)]
  [ValidateSet('1048383', '1465706')]
  [string] $Revision
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if (-not $IsWindows -or (node -p process.arch) -cne 'x64') {
  throw 'This fixture requires a Windows x64 process.'
}

$root = Join-Path $env:RUNNER_TEMP ('offline dispatch ' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $root
$root = (node -p 'require("node:fs").realpathSync(process.argv[1])' $root)
$consumer = Join-Path $root 'consumer'
$verified = Join-Path $root 'verified package'
$markers = Join-Path $root 'inert receipts'
$release = Join-Path $markers 'stop'
$nonce = [Guid]::NewGuid().ToString('N')
$decoyProcess = $null
$ownedProcess = $null
$env:CHVM_HOME = Join-Path $root 'browser home with spaces'
$env:CHVM_ERROR_REPORTING = '0'
$env:CHVM_DISPATCH_FIXTURE_ROOT = $markers
$env:CHVM_DISPATCH_FIXTURE_NONCE = $nonce
$env:NO_COLOR = '1'
$env:npm_config_cache = Join-Path $root 'npm cache'
$env:npm_config_registry = 'https://registry.npmjs.org/'
$env:npm_config_ignore_scripts = 'true'
$env:npm_config_offline = 'false'
$null = New-Item -ItemType Directory -Path $consumer, $verified, $markers
Set-Content -LiteralPath (Join-Path $consumer 'package.json') -Value '{"private":true}'

function Read-AdmittedMarker($Marker, [string] $ExpectedExe, [string] $ExpectedProfile, [datetime] $NotBeforeUtc) {
  $lines = @(Get-Content -LiteralPath $Marker.FullName)
  if ($lines.Count -ne 4 -or $lines[0] -cne $nonce -or $lines[2] -cne '1' -or
      -not [String]::Equals($lines[3], "--user-data-dir=$ExpectedProfile", [StringComparison]::OrdinalIgnoreCase)) {
    return
  }
  $processId = 0
  if (-not [int]::TryParse($lines[1], [ref] $processId) -or $processId -le 0 -or
      $Marker.Name -cne ("ready-$processId.txt")) {
    return
  }
  $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
  if ($null -eq $process) { return }
  try {
    if (-not $process.HasExited -and
        [String]::Equals($process.Path, $ExpectedExe, [StringComparison]::OrdinalIgnoreCase) -and
        $process.StartTime.ToUniversalTime() -ge $NotBeforeUtc) {
      return $process
    }
  } catch {
    # The process may have exited between the independent identity reads.
    return
  }
}

function Wait-Marker([string] $ExpectedExe, [string] $ExpectedProfile, [datetime] $NotBeforeUtc) {
  $deadline = [Diagnostics.Stopwatch]::StartNew()
  while ($deadline.Elapsed.TotalSeconds -lt 12) {
    $owned = @(
      Get-ChildItem -LiteralPath $markers -Filter 'ready-*.txt' -File | ForEach-Object {
        Read-AdmittedMarker $_ $ExpectedExe $ExpectedProfile $NotBeforeUtc
      }
    )
    if ($owned.Count -gt 1) { throw 'More than one live fixture owned the receipt.' }
    if ($owned.Count -eq 1) { return $owned[0] }
    Start-Sleep -Milliseconds 100
  }
  throw 'No matching live inert fixture receipt before the deadline.'
}

try {
  Push-Location $consumer
  try {
    $pack = npm pack chvm@1.16.1 --ignore-scripts --json --pack-destination $root
    if ($LASTEXITCODE -ne 0) { throw 'Published package download failed.' }
    $packages = @(($pack -join [Environment]::NewLine) | ConvertFrom-Json)
    if ($packages.Count -ne 1 -or $packages[0].name -cne 'chvm' -or
        $packages[0].version -cne '1.16.1' -or $packages[0].filename -cne 'chvm-1.16.1.tgz') {
      throw 'Wrong published package.'
    }
    $tarball = Join-Path $root 'chvm-1.16.1.tgz'
    $digest = (Get-FileHash -LiteralPath $tarball -Algorithm SHA512).Hash
    $expectedSRI = 'sha512-gd69I//wOVQlwz+v8TuiVk6TFQMlqd329JVjQQPdkj26R3ttiQ38vtLKVCf9qd9lp67B0P5lkvcSmVxYZLgWJw=='
    if ('sha512-' + [Convert]::ToBase64String([Convert]::FromHexString($digest)) -cne $expectedSRI) {
      throw 'Published bytes differ from the sealed release.'
    }
    tar -xzf $tarball -C $verified package/dist/cli.cjs package/package.json
    if ($LASTEXITCODE -ne 0) { throw 'Could not extract verified package entries.' }

    # Prime npm's isolated exec cache without running any chvm command or installing Chromium.
    npm exec --yes --package=chvm@1.16.1 -- node --version
    if ($LASTEXITCODE -ne 0) { throw 'npm exec cache warmup failed.' }
    $installs = @(
      Get-ChildItem -LiteralPath (Join-Path $env:npm_config_cache '_npx') -Directory |
        ForEach-Object {
          $cached = Join-Path $_.FullName 'node_modules/chvm'
          if (Test-Path -LiteralPath (Join-Path $cached 'dist/cli.cjs') -PathType Leaf) { $cached }
        }
    )
    if ($installs.Count -ne 1) { throw 'Expected exactly one cached chvm installation.' }
    foreach ($file in @('dist/cli.cjs', 'package.json')) {
      $cacheHash = (Get-FileHash -LiteralPath (Join-Path $installs[0] $file) -Algorithm SHA512).Hash
      $releaseHash = (Get-FileHash -LiteralPath (Join-Path (Join-Path $verified 'package') $file) -Algorithm SHA512).Hash
      if ($cacheHash -cne $releaseHash) { throw 'npm exec cache differs from the verified release.' }
    }

    $label = @{
      '1048383' = '108.0.5306.0'
      '1465706' = '138.0.7204.185'
    }[$Revision]
    $directory = Join-Path (Join-Path $env:CHVM_HOME 'installs') $label
    $profile = Join-Path (Join-Path $env:CHVM_HOME 'profiles') $label
    $null = New-Item -ItemType Directory -Path $directory -Force
    $expectedExe = Join-Path $directory 'chrome.exe'
    $decoyExe = Join-Path $root 'other image.exe'
    $csc = Join-Path $env:SystemRoot 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    $fixture = Join-Path $PSScriptRoot 'inert-desktop-dispatch.cs'
    & $csc '/nologo' '/platform:x64' '/target:winexe' "/out:$expectedExe" $fixture
    if ($LASTEXITCODE -ne 0) { throw 'Could not compile the inert fixture.' }
    Copy-Item -LiteralPath $expectedExe -Destination $decoyExe

    # Seed only the exact receipt for a synthetic executable. No manifest or browser archive.
    $installed = @{}
    $installed[$label] = @{ revision = $Revision; path = $directory }
    $installed | ConvertTo-Json -Compress |
      Set-Content -LiteralPath (Join-Path $env:CHVM_HOME 'installed.json') -Encoding utf8NoBOM

    # Positive control for the observer with a byte-identical copy, then require its rejection
    # for our subject path. Both carry the same nonce and exact argument.
    $decoyProcess = Start-Process -FilePath $decoyExe -ArgumentList ('"--user-data-dir={0}"' -f $profile) -PassThru
    $seenDecoy = Wait-Marker $decoyExe $profile ([datetime]::MinValue)
    if ($seenDecoy.Id -ne $decoyProcess.Id) { throw 'Observer lost the independently started control.' }
    $decoyMarker = Get-Item -LiteralPath (Join-Path $markers "ready-$($seenDecoy.Id).txt")
    if (Read-AdmittedMarker $decoyMarker $expectedExe $profile ([datetime]::MinValue)) {
      throw 'Observer admitted the wrong image before the CLI ran.'
    }
    if (Read-AdmittedMarker $decoyMarker $decoyExe ($profile + '-wrong') ([datetime]::MinValue)) {
      throw 'Observer admitted the wrong profile.'
    }

    $started = [datetime]::UtcNow
    $output = @(npx --offline --yes chvm@1.16.1 open $Revision 2>&1)
    if ($LASTEXITCODE -ne 0 -or ($output -join " ") -cne "Opening Chromium $label...") {
      throw 'Documented offline npm command did not dispatch the installed synthetic fixture.'
    }
    $ownedProcess = Wait-Marker $expectedExe $profile $started
    if ($ownedProcess.Id -eq $seenDecoy.Id -or -not (Test-Path -LiteralPath $profile -PathType Container)) {
      throw 'Dispatch did not create the managed profile and separate live process.'
    }
    if (Get-ChildItem -LiteralPath $env:CHVM_HOME -Filter 'available*.json' -File) {
      throw 'Offline dispatch unexpectedly created or retrieved a catalog.'
    }
    Write-Host "Pinned offline npm command dispatched and bound live synthetic process for revision $Revision."
    Write-Host "Scope: npm package cache warmed online and byte-checked; dispatch then used npm offline mode."
    Write-Host "Synthetic process identity only; no browser, GUI, orphan, or network-isolation proof."
  } finally {
    Pop-Location
  }
} finally {
  # Each fixture has its own hard lifetime as well; do not kill an arbitrary PID.
  $null = New-Item -ItemType File -Path $release -Force
  foreach ($process in @($ownedProcess, $decoyProcess)) {
    if ($null -ne $process -and -not $process.WaitForExit(5000)) {
      throw 'Inert fixture did not exit after its stop marker.'
    }
  }
  Remove-Item -LiteralPath $root -Recurse -Force
}
