# A Windows-only exact packaged release test. Call explicitly from its owning PR;
# this fixture is not wired into CI until the corresponding provider code exists.
param(
  [Parameter(Mandatory)][string] $Tarball,
  [Parameter(Mandatory)][string] $Version,
  [Parameter(Mandatory)][string] $Integrity
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:GITHUB_REPOSITORY -cne 'amirkabiri/chvm' -or
    $env:RUNNER_OS -cne 'Windows' -or $env:RUNNER_ARCH -cne 'X64' -or
    -not [Environment]::Is64BitProcess -or -not $env:RUNNER_TEMP) {
  throw 'This fixture requires an owner-controlled Windows x64 Actions runner.'
}
if (@(Get-CimInstance Win32_Processor | Where-Object Architecture -ne 9).Count -ne 0) {
  throw 'The runner is not a native Windows AMD64 host.'
}
$file = Get-Item -LiteralPath $Tarball
if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    $Integrity -cnotmatch '^sha512-[A-Za-z0-9+/]{86}==$') {
  throw 'Expected one exact packed package and its SHA-512 integrity.'
}
$hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA512).Hash
if (('sha512-' + [Convert]::ToBase64String([Convert]::FromHexString($hash))) -cne $Integrity) {
  throw 'Packed package did not match the reviewed integrity.'
}

$root = Join-Path $env:RUNNER_TEMP ('chvm packed legacy ' + [Guid]::NewGuid().ToString('N'))
$consumer = Join-Path $root 'offline consumer'
$home = Join-Path $root 'fresh browser home'
$denyLog = Join-Path $root 'network-attempt'
$denyPreload = Join-Path $root 'deny-network.cjs'
$envNames = @('CHVM_HOME','CHVM_WINDOWS_HISTORICAL_PREVIEW','CHVM_DISABLE_UPDATE_CHECK','CHVM_SMOKE_DENY_LOG',
  'NODE_OPTIONS','NO_COLOR','npm_config_cache')
$previous = @{}
foreach ($name in $envNames) { $previous[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
New-Item -ItemType Directory -Path $consumer,$home | Out-Null
try {
  Set-Content -LiteralPath (Join-Path $consumer 'package.json') -Encoding utf8NoBOM -Value '{"private":true}'
  $env:npm_config_cache = Join-Path $root 'npm cache'
  $env:NODE_OPTIONS = $null
  Push-Location $consumer
  try {
    & npm install --offline --ignore-scripts --no-audit --no-fund --no-save --no-package-lock $file.FullName | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Offline packed install failed.' }
  } finally { Pop-Location }

  $package = Join-Path $consumer 'node_modules\chvm'
  $manifest = Get-Content -LiteralPath (Join-Path $package 'package.json') -Raw | ConvertFrom-Json
  if ($manifest.name -cne 'chvm' -or $manifest.version -cne $Version -or
      @('dist/cli.cjs','./dist/cli.cjs') -cnotcontains $manifest.bin.chvm) {
    throw 'Packed manifest version or CLI target did not match.'
  }
  $bin = Join-Path $package 'dist\cli.cjs'
  $env:CHVM_HOME = $home
  $env:CHVM_DISABLE_UPDATE_CHECK = '1'
  $env:CHVM_SMOKE_DENY_LOG = $denyLog
  $env:NO_COLOR = '1'
  @'
const fs = require('node:fs');
const fail = () => {
  fs.appendFileSync(process.env.CHVM_SMOKE_DENY_LOG, 'network attempt\n');
  throw new Error('Unexpected network access in offline CLI fixture');
};
globalThis.fetch = fail;
require('node:net').Socket.prototype.connect = fail;
for (const module of [require('node:http'), require('node:https')]) {
  module.request = fail;
  module.get = fail;
}
'@ | Set-Content -LiteralPath $denyPreload -Encoding utf8NoBOM
  $offline = '--require="' + $denyPreload + '"'
  $env:NODE_OPTIONS = $offline

  function Invoke-Packed([string[]] $Arguments, [bool] $ExpectedFailure = $false) {
    $lines = & node $bin @Arguments 2>&1
    $code = $LASTEXITCODE
    if (($code -ne 0) -ne $ExpectedFailure) {
      throw "Packed CLI returned an unexpected status for $($Arguments[0]): $code"
    }
    ($lines | Out-String).Trim()
  }
  if ((Invoke-Packed @('--version')) -cne $Version) { throw 'Packed CLI version mismatch.' }

  # Normal commands must not acquire or advertise the pin unless precisely opted in.
  foreach ($gate in @($null,'true','01',' 1','1 ')) {
    $env:CHVM_WINDOWS_HISTORICAL_PREVIEW = $gate
    $list = Invoke-Packed @('ls','--json') | ConvertFrom-Json
    if (@($list.available).Count -ne 0) { throw 'Default or ambiguous opt-in changed the empty catalog.' }
  }
  $env:CHVM_WINDOWS_HISTORICAL_PREVIEW = $null
  $null = Invoke-Packed @('install','587811') $true
  $null = Invoke-Packed @('which','587811','--json') $true
  if (Test-Path -LiteralPath $denyLog) { throw 'An offline guard tried to make a network request.' }

  $env:CHVM_WINDOWS_HISTORICAL_PREVIEW = '1'
  $list = Invoke-Packed @('ls','--json') | ConvertFrom-Json
  $rows = @($list.available)
  if ($rows.Count -ne 1 -or $rows[0].version -cne '70.0.3538.0' -or
      $rows[0].channel -cne 'Preview' -or [string]$rows[0].chromium_main_branch_position -cne '587811') {
    throw 'The explicit opt-in did not advertise the one reviewed historical pin.'
  }
  $null = Invoke-Packed @('install','587812') $true
  if (Test-Path -LiteralPath $denyLog) { throw 'An unapproved pin tried to make a network request.' }

  # Only the initial exact install may request its verified official archive.
  $env:NODE_OPTIONS = $null
  $null = Invoke-Packed @('install','587811')
  $env:NODE_OPTIONS = $offline
  $resolved = Invoke-Packed @('which','587811','--json') | ConvertFrom-Json
  if ($resolved.schemaVersion -ne 1 -or $resolved.provider -cne 'chromium-snapshot' -or
      $resolved.versionLabel -cne '70.0.3538.0' -or $resolved.revision -cne '587811') {
    throw 'The normal lookup did not return the exact reviewed install receipt.'
  }
  $executable = Get-Item -LiteralPath $resolved.executablePath
  $installRoot = [IO.Path]::GetFullPath((Join-Path $home 'installs')).TrimEnd('\') + '\'
  if ($executable.PSIsContainer -or ($executable.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      $executable.Name -ine 'chrome.exe' -or
      -not $executable.FullName.StartsWith($installRoot,[StringComparison]::OrdinalIgnoreCase) -or
      (Get-FileHash -LiteralPath $executable.FullName -Algorithm SHA256).Hash.ToLowerInvariant() -cne
        '1417e4856342a6a2510a3a00a19758499a5416a20d23d2205fbc0d4b4f2a8674') {
    throw 'Normal install did not yield the independently reviewed native AMD64 executable.'
  }
  $null = Invoke-Packed @('install','587811')
  if ((Invoke-Packed @('which','587811')) -ine $executable.FullName -or
      (Test-Path -LiteralPath $denyLog)) {
    throw 'Warm install/lookup changed paths or attempted a network request.'
  }
  Write-Output 'Exact packed chvm Windows AMD64 M70: default denied, opt-in listed, normal install and lookup verified, warm operations offline. Browser not executed by this fixture.'
} finally {
  foreach ($name in $envNames) { [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process') }
  if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
