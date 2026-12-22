# Disposable repo CI only. No browser execution, publisher, registry publication or existing ACL changes.
[CmdletBinding()]
param([Parameter(Mandatory)][string] $Reviewed)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:GITHUB_REPOSITORY -cne 'amirkabiri/chvm' -or
    $env:GITHUB_EVENT_NAME -cne 'pull_request' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:RUNNER_ARCH -cne 'X64' -or -not [Environment]::Is64BitProcess) { throw 'Disposable stock x64 only.' }
$reviewedRoot = (Resolve-Path -LiteralPath $Reviewed).Path
if ((git -C $reviewedRoot rev-parse HEAD) -cne '5e829371a43e3c908bdaa340c377444542d6a529') { throw 'Wrong immutable reviewed checkout.' }
$known = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
if (!$known -or ((Get-Item -LiteralPath $known).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Expected stock local folder.' }
$slot = Join-Path $env:RUNNER_TEMP ('m70 probe build ' + [Guid]::NewGuid().ToString('N'))
$root = Join-Path $known ('chvm-m70-handle-' + [Guid]::NewGuid().ToString('N'))
$homePath = Join-Path $root 'browser home'
$profiles = Join-Path $homePath 'profiles'
$consumer = Join-Path $slot 'offline consumer'
$null = New-Item -ItemType Directory -Path $slot,$profiles,$consumer
$guest = $null
$password = $null
try {
  $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
  $msvc = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
  if (!$msvc) { throw 'Expected stock x64 compiler.' }
  $env:CHVM_TEST_VCVARS = Join-Path $msvc 'VC\Auxiliary\Build\vcvars64.bat'
  $env:CHVM_TEST_SLOT = $slot
  & node (Join-Path $PSScriptRoot 'prepare.mjs') $reviewedRoot (Join-Path $slot 'inventory.generated.h')
  if ($LASTEXITCODE -ne 0) { throw 'Exact reviewed inventory generation failed.' }
  & cmd.exe /d /c scripts\research\windows-m70-native-admission\compile.cmd
  if ($LASTEXITCODE -ne 0) { throw 'Native x64 fixture build failed.' }
  $helper = Join-Path $slot 'm70-native.exe'
  $stream = [IO.File]::OpenRead($helper)
  $binary = [IO.BinaryReader]::new($stream)
  try {
    if ($binary.ReadUInt16() -ne 0x5a4d) { throw 'Invalid fixture DOS header.' }
    $stream.Position = 0x3c
    $offset = $binary.ReadUInt32()
    if ($offset -lt 64 -or $offset -gt ($stream.Length - 6)) { throw 'Invalid fixture PE offset.' }
    $stream.Position = $offset
    if ($binary.ReadUInt32() -ne 0x4550 -or $binary.ReadUInt16() -ne 0x8664) { throw 'Fixture not AMD64.' }
  } finally { $binary.Dispose(); $stream.Dispose() }
  $env:npm_config_cache = Join-Path $slot 'npm cache'
  $env:NODE_OPTIONS = $null
  Push-Location $reviewedRoot
  try {
    & pnpm install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw 'Could not install reviewed build dependencies.' }
    & pnpm build
    if ($LASTEXITCODE -ne 0) { throw 'Could not build the immutable reviewed source.' }
    $packed = & npm pack --offline --ignore-scripts --json --pack-destination $slot
    if ($LASTEXITCODE -ne 0) { throw 'Could not pack reviewed CLI.' }
    $archives = @($packed | Out-String | ConvertFrom-Json)
    if ($archives.Count -ne 1 -or $archives[0].name -cne 'chvm' -or $archives[0].filename -cne "chvm-$($archives[0].version).tgz") {
      throw 'Unexpected reviewed pack identity.'
    }
    $tarball = Join-Path $slot $archives[0].filename
    $hash = (Get-FileHash -LiteralPath $tarball -Algorithm SHA512).Hash
    if (('sha512-' + [Convert]::ToBase64String([Convert]::FromHexString($hash))) -cne $archives[0].integrity) { throw 'Reviewed pack hash mismatch.' }
  } finally { Pop-Location }
  Set-Content -LiteralPath (Join-Path $consumer 'package.json') -Encoding utf8NoBOM -Value '{"private":true}'
  Push-Location $consumer
  try {
    & npm install --offline --ignore-scripts --no-audit --no-fund --no-save --no-package-lock $tarball | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Reviewed packed CLI install failed.' }
  } finally { Pop-Location }
  $env:CHVM_HOME = $homePath
  $env:CHVM_WINDOWS_HISTORICAL_PREVIEW = '1'
  $env:CHVM_DISABLE_UPDATE_CHECK = '1'
  $env:CHVM_ERROR_REPORTING = '0'
  $bin = Join-Path $consumer 'node_modules\chvm\dist\cli.cjs'
  & node $bin install 587811
  if ($LASTEXITCODE -ne 0) { throw 'Exact pinned Chromium installation failed.' }
  $matched = (& node $bin which 587811 --json) | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0 -or $matched.revision -cne '587811' -or $matched.versionLabel -cne '70.0.3538.0' -or
      $matched.executablePath -ine (Join-Path $homePath 'installs\70.0.3538.0\chrome.exe')) { throw 'Managed install receipt is not exact.' }

  # One synthetic local nonadmin, no existing user, no ACL edit. The helper
  # uses a network logon token only for ACL checks, never loads a guest profile.
  $name = 'ChvmM70' + [Guid]::NewGuid().ToString('N').Substring(0,12)
  $password = 'Aa4!' + [Guid]::NewGuid().ToString('N')
  $guest = New-LocalUser -Name $name -Password (ConvertTo-SecureString $password -AsPlainText -Force) -AccountNeverExpires
  Add-LocalGroupMember -SID ([Security.Principal.SecurityIdentifier]::new('S-1-5-32-545')) -Member $guest
  $env:CHVM_FIXTURE_GUEST = $name
  $env:CHVM_FIXTURE_GUEST_SID = $guest.SID.Value
  $env:CHVM_FIXTURE_GUEST_PASSWORD = $password
  $env:CHVM_M70_NATIVE_EXE = $helper
  $env:CHVM_M70_FIXTURE_HOME = $homePath
  $env:CHVM_M70_STOCK_LOCAL = $known
  & node (Join-Path $PSScriptRoot 'check.mjs')
  if ($LASTEXITCODE -ne 0) { throw 'Native Windows fixture refused or one of its tests failed.' }
} finally {
  $password = $null
  $env:CHVM_FIXTURE_GUEST_PASSWORD = $null
  try {
    if ($guest) {
      Remove-LocalUser -SID $guest.SID
      if (Get-LocalUser -SID $guest.SID -ErrorAction SilentlyContinue) { throw 'Synthetic guest was not removed.' }
    }
  } finally {
    try { Remove-Item -LiteralPath $root -Recurse -Force }
    finally { Remove-Item -LiteralPath $slot -Recurse -Force }
  }
}
