# Verify one exact packed CLI on the stock Windows x64 pilot runner.
# This downloads and verifies the pinned research archive but never launches Chromium.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Tarball,
  [Parameter(Mandatory)][ValidatePattern('\A[0-9]+\.[0-9]+\.[0-9]+\z')][string]$Version,
  [Parameter(Mandatory)][ValidatePattern('\Asha512-[A-Za-z0-9+/]{86}==\z')][string]$Integrity
)

$ErrorActionPreference = 'Stop'
# The negative CLI checks deliberately expect a nonzero native exit status.
$PSNativeCommandUseErrorActionPreference = $false

$Tarball = (Get-Item -LiteralPath $Tarball).FullName
$sha512 = (Get-FileHash -LiteralPath $Tarball -Algorithm SHA512).Hash
$actualIntegrity = 'sha512-' + [Convert]::ToBase64String([Convert]::FromHexString($sha512))
if ($actualIntegrity -cne $Integrity) {
  throw 'Candidate SHA-512 does not match the expected release artifact'
}

if (-not $IsWindows -or $env:RUNNER_OS -cne 'Windows' -or $env:RUNNER_ARCH -cne 'X64' -or
    [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
  throw 'The historical pilot check requires the Windows x64 runner'
}
if (-not $env:RUNNER_TEMP -or -not (Test-Path -LiteralPath $env:RUNNER_TEMP -PathType Container)) {
  throw 'The historical pilot check requires the runner scratch directory'
}

$base = Join-Path $env:RUNNER_TEMP ('chvm historical pilot ' + [Guid]::NewGuid().ToString('N'))
$consumer = Join-Path $base 'clean npm consumer'
$research = Join-Path $base 'isolated research home'
$ordinary = Join-Path $base 'empty ordinary home'
$other = Join-Path $base 'different caller'
$isolatedProfile = Join-Path $base 'empty user profile'
$defaultHome = Join-Path $isolatedProfile '.chvm'
$cache = Join-Path $base 'isolated npm cache'
$npmrc = Join-Path $base 'npmrc'
$oldChvmHome = $env:CHVM_HOME
$oldUserProfile = $env:USERPROFILE

New-Item -ItemType Directory -Path $base | Out-Null
try {
  New-Item -ItemType Directory -Path $consumer,$research,$ordinary,$other,$isolatedProfile | Out-Null
  New-Item -ItemType File -Path $npmrc | Out-Null
  Set-Content -LiteralPath (Join-Path $consumer 'package.json') -Value '{"private":true}' -Encoding utf8
  Push-Location $consumer
  try {
    npm install --offline --ignore-scripts --no-audit --no-fund --no-save --no-package-lock --cache $cache --userconfig $npmrc $Tarball
    if ($LASTEXITCODE -ne 0) { throw 'Offline install failed' }
  } finally {
    Pop-Location
  }
  $packageDir = Join-Path $consumer 'node_modules/chvm'
  $manifest = Get-Content -LiteralPath (Join-Path $packageDir 'package.json') -Raw | ConvertFrom-Json
  if ($manifest.name -cne 'chvm' -or $manifest.version -cne $Version) {
    throw 'Unexpected installed package name or version'
  }

  $env:CHVM_HOME = $ordinary
  $env:USERPROFILE = $isolatedProfile
  $cli = Join-Path $packageDir 'dist/cli.cjs'
  $cliVersion = ((node $cli --version) | Out-String).Trim()
  if ($LASTEXITCODE -ne 0 -or $cliVersion -cne $Version) { throw 'Unexpected installed CLI version' }

  $installed = ((node $cli research install 664998 --directory $research --local-test-only) | Out-String).Trim()
  if ($LASTEXITCODE -ne 0) { throw 'Exact historical install failed' }
  $collision = ((node $cli research install 664998 --directory $ordinary --local-test-only 2>&1) | Out-String)
  if ($LASTEXITCODE -ne 1 -or $collision -notmatch 'must not overlap ordinary chvm storage') {
    throw 'Research install did not reject the ordinary home for the expected reason'
  }
  $expected = Join-Path $research 'chromium-664998/chrome-win/chrome.exe'
  if ([IO.Path]::GetFullPath($installed) -ine [IO.Path]::GetFullPath($expected) -or
      -not (Test-Path -LiteralPath $expected -PathType Leaf)) {
    throw 'Install did not return the exact isolated executable'
  }
  $receiptPath = Join-Path $research 'chromium-664998/historical-research-receipt.json'
  $receipt = Get-Content -LiteralPath $receiptPath -Raw | ConvertFrom-Json
  $exeHash = (Get-FileHash -LiteralPath $expected -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($receipt.kind -cne 'isolated-historical-research' -or $receipt.schemaVersion -ne 1 -or
      $receipt.revision -cne '664998' -or $receipt.platform -cne 'Win_x64' -or
      $receipt.generation -cne '1559265393045561' -or $receipt.bytes -ne 147359781 -or
      $receipt.sha256 -cne '2856c7bbf1a0bf682c772f6d553273dc26ff46d9d8bdf7915f236cb232302da8' -or
      $receipt.executableSha256 -cne $exeHash) {
    throw 'Pilot receipt did not record the exact archive and direct executable'
  }

  Push-Location $other
  try {
    $located = ((node $cli research which 664998 --directory $research) | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or $located -ine $installed) { throw 'Exact research lookup failed' }
  } finally {
    Pop-Location
  }
  $lookupErrors = Join-Path $base 'ordinary lookup stderr'
  foreach ($ordinaryHome in @($ordinary, $research)) {
    $env:CHVM_HOME = $ordinaryHome
    $normal = ((node $cli which 664998 2>$lookupErrors) | Out-String).Trim()
    if ($LASTEXITCODE -ne 1 -or $normal -or
        (Get-Content -LiteralPath $lookupErrors -Raw).Trim() -cne
          'Error: No installed Chromium snapshot matches the requested selector.') {
      throw 'Ordinary lookup did not report a missing snapshot without returning a path'
    }
  }
  $researchEntries = @(Get-ChildItem -LiteralPath $research -Force)
  $installEntries = @(Get-ChildItem -LiteralPath (Split-Path -Parent $receiptPath) -Force).Name | Sort-Object
  if (@(Get-ChildItem -LiteralPath $ordinary -Force).Count -ne 0 -or
      (Test-Path -LiteralPath $defaultHome) -or
      $researchEntries.Count -ne 1 -or $researchEntries[0].Name -cne 'chromium-664998' -or
      ($installEntries -join '|') -cne 'chrome-win|historical-research-receipt.json') {
    throw 'Unexpected ordinary state or additional research state after the pilot checks'
  }
} finally {
  $env:CHVM_HOME = $oldChvmHome
  $env:USERPROFILE = $oldUserProfile
  Remove-Item -LiteralPath $base -Recurse -Force
}

Write-Host "Verified chvm@${Version}'s exact artifact on the Windows x64 runner: research install and lookup only; no Chromium launch."
$global:LASTEXITCODE = 0
