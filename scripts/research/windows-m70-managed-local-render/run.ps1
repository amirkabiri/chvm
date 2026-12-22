
# Owner-run disposable Windows only. Builds a local private package, never publishes and runs only the qualified contained local fixture.
param([Parameter(Mandatory)][string] $Reviewed,[Parameter(Mandatory)][string] $NativeReview,
  [Parameter(Mandatory)][string] $Binding,[Parameter(Mandatory)][string] $Transport,[Parameter(Mandatory)][string] $Egress)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:GITHUB_REPOSITORY -cne 'amirkabiri/chvm' -or
    $env:GITHUB_EVENT_NAME -cne 'pull_request' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:RUNNER_ARCH -cne 'X64' -or -not [Environment]::Is64BitProcess) { throw 'Disposable stock Windows x64 only.' }
$base = '7d9f371aca53f5362746a8a58e91b331acbed375'
if ((git rev-parse HEAD^1) -cne $base) { throw 'Expected exact reviewed base.' }
$reviewedRoot = (Resolve-Path -LiteralPath $Reviewed).Path
$nativeRoot = (Resolve-Path -LiteralPath $NativeReview).Path
$known = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
if (!$known -or ((Get-Item -LiteralPath $known).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Expected direct stock local folder.' }
$slot = Join-Path $env:RUNNER_TEMP ('chvm M70 private package ' + [Guid]::NewGuid().ToString('N'))
$work = Join-Path $slot 'pinned worktree'
$root = Join-Path $known ('chvm-m70-handle-' + [Guid]::NewGuid().ToString('N'))
$homePath = Join-Path $root 'browser home'
$profiles = Join-Path $homePath 'profiles'
$consumer = Join-Path $root 'offline consumer'
$null = New-Item -ItemType Directory -Path $work,$profiles,$consumer
$rules = [Collections.Generic.List[string]]::new()
$launchAttempted = $false
$images = @()
try {
  $sourceArchive = Join-Path $slot 'main-tree.tar'
  & git archive --format=tar "--output=$sourceArchive" $base
  if ($LASTEXITCODE -ne 0) { throw 'Exact main archive failed.' }
  & tar.exe -xf $sourceArchive -C $work
  if ($LASTEXITCODE -ne 0) { throw 'Exact main unpack failed.' }
  & node (Join-Path $PSScriptRoot 'prepare.mjs') $work $reviewedRoot $nativeRoot (Resolve-Path $Binding).Path (Resolve-Path $Transport).Path (Resolve-Path $Egress).Path $slot
  if ($LASTEXITCODE -ne 0) { throw 'Immutable private composition failed.' }
  $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
  $msvc = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
  if (!$msvc) { throw 'Expected stock x64 compiler.' }
  $env:CHVM_TEST_VCVARS = Join-Path $msvc 'VC\Auxiliary\Build\vcvars64.bat'
  $env:CHVM_TEST_SLOT = $slot
  & cmd.exe /d /c scripts\research\windows-m70-managed-local-render\compile.cmd browser
  if ($LASTEXITCODE -ne 0) { throw 'Exact browser admission helper build failed.' }
  $browserHelper = Join-Path $slot 'm70-native.exe'
  $browserSha = (Get-FileHash -LiteralPath $browserHelper -Algorithm SHA256).Hash.ToLowerInvariant()
  Set-Content -LiteralPath (Join-Path $slot 'browser-helper.seal.h') -Encoding utf8NoBOM -Value ('static constexpr const wchar_t* expected_helper_sha=L"' + $browserSha + '";')
  & cmd.exe /d /c scripts\research\windows-m70-managed-local-render\compile.cmd guardian
  if ($LASTEXITCODE -ne 0) { throw 'Exact guardian/lease build failed.' }
  $helper = Join-Path $slot 'm70-guardian.exe'
  $data = [IO.File]::ReadAllBytes($helper)
  if ($data.Length -lt 1024 -or $data.Length -gt 2097152 -or
      [BitConverter]::ToUInt16($data,0) -ne 0x5a4d) { throw 'Not a bounded PE header.' }
  $offset = [BitConverter]::ToInt32($data,0x3c)
  if ($offset -lt 64 -or $offset -gt ($data.Length - 26) -or
      [BitConverter]::ToUInt32($data,$offset) -ne 0x4550 -or
      [BitConverter]::ToUInt16($data,$offset+4) -ne 0x8664 -or
      [BitConverter]::ToUInt16($data,$offset+24) -ne 0x20b) { throw 'Expected AMD64 PE32+.' }
  $sha = (Get-FileHash -LiteralPath $helper -Algorithm SHA256).Hash.ToLowerInvariant()
  $origin = (Get-FileHash -LiteralPath (Join-Path $slot 'managed.cpp') -Algorithm SHA256).Hash.ToLowerInvariant()
  $seal = [ordered]@{size=$data.Length;sha256=$sha;sourceSha256=$origin}
  Set-Content -LiteralPath (Join-Path $work 'src\lib\windows-private-seal.ts') -Encoding utf8NoBOM -Value ("export const privateHelperSeal = " + ($seal | ConvertTo-Json -Compress) + " as const;")
  Write-Output ('Sealed native artifact: ' + ($seal | ConvertTo-Json -Compress))
  $env:npm_config_cache = Join-Path $slot 'npm cache'
  $env:NODE_OPTIONS = $null
  $manifestPath = Join-Path $work 'package.json'
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  $manifest | Add-Member -MemberType NoteProperty -Name private -Value $true -Force
  $manifest.version += '-private.m70-render'
  $manifest.files = @('dist/cli.cjs','dist/m70-native.exe','dist/m70-guardian.exe')
  $manifest | ConvertTo-Json -Depth 30 | Set-Content -LiteralPath $manifestPath -Encoding utf8NoBOM
  Push-Location $work
  try {
    & pnpm install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw 'Could not install reviewed dependencies.' }
    & pnpm exec tsc --noEmit --noUnusedLocals --noUnusedParameters
    if ($LASTEXITCODE -ne 0) { throw 'Private candidate type check failed.' }
    & pnpm build
    if ($LASTEXITCODE -ne 0) { throw 'Private CLI build failed.' }
    Copy-Item -LiteralPath $helper -Destination (Join-Path $work 'dist\m70-guardian.exe')
    Copy-Item -LiteralPath $browserHelper -Destination (Join-Path $work 'dist\m70-native.exe')
    $manifest.scripts = @{}
    $manifest | ConvertTo-Json -Depth 30 | Set-Content -LiteralPath $manifestPath -Encoding utf8NoBOM
    $pack = & npm pack --offline --ignore-scripts --json --pack-destination $slot
    if ($LASTEXITCODE -ne 0) { throw 'Private npm shape failed.' }
    $archives = @($pack | Out-String | ConvertFrom-Json)
    if ($archives.Count -ne 1 -or $archives[0].name -cne 'chvm' -or $archives[0].version -cne $manifest.version -or
        $archives[0].filename -cne "chvm-$($manifest.version).tgz") { throw 'Private pack identity mismatch.' }
    $tarball = Join-Path $slot $archives[0].filename
    $dig = (Get-FileHash -LiteralPath $tarball -Algorithm SHA512).Hash
    if (('sha512-' + [Convert]::ToBase64String([Convert]::FromHexString($dig))) -cne $archives[0].integrity) { throw 'Private pack hash mismatch.' }
    Write-Output ('Local private pack SHA-512: ' + $archives[0].integrity)
  } finally { Pop-Location }
  Set-Content -LiteralPath (Join-Path $consumer 'package.json') -Encoding utf8NoBOM -Value '{"private":true}'
  Push-Location $consumer
  try {
    & npm install --offline --ignore-scripts --no-audit --no-fund --no-save --no-package-lock $tarball | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Private pack consumer install failed.' }
  } finally { Pop-Location }
  $env:CHVM_HOME = $homePath
  $env:CHVM_WINDOWS_HISTORICAL_PREVIEW = '1'
  $env:CHVM_DISABLE_UPDATE_CHECK = '1'
  $env:CHVM_ERROR_REPORTING = '0'
  $env:CHVM_M70_HELPER_SHA256 = $sha
  $shim = Join-Path $consumer 'node_modules\.bin\chvm.cmd'
  if ((& $shim --version) -cne $manifest.version -or $LASTEXITCODE -ne 0) { throw 'Installed npm shim did not identify the private pack.' }
  & $shim install 587811
  if ($LASTEXITCODE -ne 0) { throw 'Exact Windows M70 installation failed.' }

  # Add only temporary exact-image stock denies; if cleanup cannot prove
  # all verified images stopped, retain these rules until VM teardown.
  $images = @('chrome.exe','interactive_ui_tests.exe','notification_helper.exe' |
    ForEach-Object { Join-Path $homePath ('installs\70.0.3538.0\' + $_) })
  $profilesOn = @(Get-NetFirewallProfile -PolicyStore ActiveStore)
  if ($profilesOn.Count -ne 3 -or @($profilesOn | Where-Object Enabled -ne 'True').Count -ne 0) {
    throw 'Original firewall profiles must already be enabled.'
  }
  foreach ($image in $images) {
    if (!(Test-Path -LiteralPath $image -PathType Leaf) -or ((Get-Item -LiteralPath $image).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw 'Expected three direct installed regular images.'
    }
    $name = 'ChvmM70Owned-' + [Guid]::NewGuid().ToString('N')
    $rules.Add($name)
    New-NetFirewallRule -Name $name -DisplayName $name -Program $image -Direction Outbound -Action Block -Enabled True -Profile Any -RemoteAddress Any | Out-Null
    $active = Get-NetFirewallRule -PolicyStore ActiveStore -Name $name
    if ($active.Enabled -ne 'True' -or $active.Action -ne 'Block' -or $active.Direction -ne 'Outbound' -or
        $active.PrimaryStatus -ne 'OK' -or ($active | Get-NetFirewallApplicationFilter).Program -ine $image -or
        (($active | Get-NetFirewallAddressFilter).RemoteAddress -join ',') -ne 'Any') {
      throw 'Exact active fixture Defender deny not proven.'
    }
  }
  $env:CHVM_M70_RENDER_SLOT = $slot
  $launchAttempted = $true
  & node (Join-Path $PSScriptRoot 'check.mjs')
  if ($LASTEXITCODE -ne 0) { throw 'Exact managed loopback/sandbox qualification refused.' }
  if (-not (Test-Path -LiteralPath (Join-Path $slot 'managed-proof-success') -PathType Leaf)) {
    throw 'Missing joined private managed launch evidence.'
  }

} finally {
  # On any missing join evidence leave the exact Defender blocks and owned
  # files for guaranteed disposable VM teardown. No other rule is touched.
  $qualifiedCleanup = !$launchAttempted -or (Test-Path -LiteralPath (Join-Path $slot 'managed-proof-success') -PathType Leaf)
  if ($qualifiedCleanup) {
    if ($launchAttempted) {
      $owned = @(Get-Process -ErrorAction Stop | Where-Object { $_.Path -and $images -contains $_.Path })
      if ($owned.Count -ne 0) { throw 'Exact browser process still present; retain Defender denies to VM teardown.' }
      $profilePath = Join-Path $homePath 'profiles'
      $profileChildren = @(Get-ChildItem -LiteralPath $profilePath -Force)
      if ($profileChildren.Count -ne 1 -or !$profileChildren[0].PSIsContainer -or
          $profileChildren[0].Name -cnotmatch '^isolated-m70-[a-f0-9]{32}$' -or
          @((Get-ChildItem -LiteralPath $root -Recurse -Force) | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }).Count -ne 0) {
        throw 'Managed scratch no longer has one direct owned profile; keep Defender denies to VM teardown.'
      }
    }
    Remove-Item -LiteralPath $root -Recurse -Force
    Remove-Item -LiteralPath $slot -Recurse -Force
    if ((Test-Path -LiteralPath $root) -or (Test-Path -LiteralPath $slot)) { throw 'Exact fixture cleanup incomplete.' }
    foreach ($name in $rules) {
      if (Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue) { Remove-NetFirewallRule -Name $name -ErrorAction Stop }
    }
    Write-Output 'Owned private profile and other fixture state cleaned up before removing only owned Defender denies.'
  } else {
    Write-Output 'Qualification withheld; exact image denies remain active for stock runner teardown.'
  }
}
