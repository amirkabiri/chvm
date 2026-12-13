
# Owner-run disposable Windows only. Builds a local private package, never publishes or opens Chromium.
param([Parameter(Mandatory)][string] $Reviewed, [Parameter(Mandatory)][string] $NativeReview)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:GITHUB_REPOSITORY -cne 'amirkabiri/chvm' -or
    $env:GITHUB_EVENT_NAME -cne 'pull_request' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:RUNNER_ARCH -cne 'X64' -or -not [Environment]::Is64BitProcess) { throw 'Disposable stock Windows x64 only.' }
$base = '17279654845d5074ad33d7c293cdc6bc9d1ba33e'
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
try {
  $sourceArchive = Join-Path $slot 'main-tree.tar'
  & git archive --format=tar "--output=$sourceArchive" $base
  if ($LASTEXITCODE -ne 0) { throw 'Exact main archive failed.' }
  & tar.exe -xf $sourceArchive -C $work
  if ($LASTEXITCODE -ne 0) { throw 'Exact main unpack failed.' }
  & node (Join-Path $PSScriptRoot 'prepare.mjs') $work $reviewedRoot $nativeRoot $slot
  if ($LASTEXITCODE -ne 0) { throw 'Immutable private composition failed.' }
  $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
  $msvc = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
  if (!$msvc) { throw 'Expected stock x64 compiler.' }
  $env:CHVM_TEST_VCVARS = Join-Path $msvc 'VC\Auxiliary\Build\vcvars64.bat'
  $env:CHVM_TEST_SLOT = $slot
  & cmd.exe /d /c scripts\research\windows-m70-private-transport\compile.cmd
  if ($LASTEXITCODE -ne 0) { throw 'Zero-argument helper build failed.' }
  $helper = Join-Path $slot 'm70-native.exe'
  $data = [IO.File]::ReadAllBytes($helper)
  if ($data.Length -lt 1024 -or $data.Length -gt 2097152 -or
      [BitConverter]::ToUInt16($data,0) -ne 0x5a4d) { throw 'Not a bounded PE header.' }
  $offset = [BitConverter]::ToInt32($data,0x3c)
  if ($offset -lt 64 -or $offset -gt ($data.Length - 26) -or
      [BitConverter]::ToUInt32($data,$offset) -ne 0x4550 -or
      [BitConverter]::ToUInt16($data,$offset+4) -ne 0x8664 -or
      [BitConverter]::ToUInt16($data,$offset+24) -ne 0x20b) { throw 'Expected AMD64 PE32+.' }
  $sha = (Get-FileHash -LiteralPath $helper -Algorithm SHA256).Hash.ToLowerInvariant()
  $origin = (Get-FileHash -LiteralPath (Join-Path $slot 'helper.cpp') -Algorithm SHA256).Hash.ToLowerInvariant()
  $seal = [ordered]@{size=$data.Length;sha256=$sha;sourceSha256=$origin}
  Set-Content -LiteralPath (Join-Path $work 'src\lib\windows-private-seal.ts') -Encoding utf8NoBOM -Value ("export const privateHelperSeal = " + ($seal | ConvertTo-Json -Compress) + " as const;")
  Write-Output ('Sealed native artifact: ' + ($seal | ConvertTo-Json -Compress))
  $env:npm_config_cache = Join-Path $slot 'npm cache'
  $env:NODE_OPTIONS = $null
  $manifestPath = Join-Path $work 'package.json'
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  $manifest | Add-Member -MemberType NoteProperty -Name private -Value $true -Force
  $manifest.version += '-private.m70'
  $manifest.files = @('dist/cli.cjs','dist/m70-native.exe')
  $manifest | ConvertTo-Json -Depth 30 | Set-Content -LiteralPath $manifestPath -Encoding utf8NoBOM
  Push-Location $work
  try {
    & pnpm install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw 'Could not install reviewed dependencies.' }
    & pnpm exec tsc --noEmit --noUnusedLocals --noUnusedParameters
    if ($LASTEXITCODE -ne 0) { throw 'Private candidate type check failed.' }
    & pnpm build
    if ($LASTEXITCODE -ne 0) { throw 'Private CLI build failed.' }
    Copy-Item -LiteralPath $helper -Destination (Join-Path $work 'dist\m70-native.exe')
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
  & node (Join-Path $PSScriptRoot 'check.mjs')
  if ($LASTEXITCODE -ne 0) { throw 'Private installed handoff refused or fixture failed.' }
} finally {
  try { Remove-Item -LiteralPath $root -Recurse -Force }
  finally { Remove-Item -LiteralPath $slot -Recurse -Force }
}
