# Disposable stock Windows runner. No browser, network use, or policy changes.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:GITHUB_REPOSITORY -cne 'amirkabiri/chvm' -or
    $env:RUNNER_OS -cne 'Windows' -or $env:RUNNER_ARCH -cne 'X64' -or
    $env:GITHUB_EVENT_NAME -cne 'pull_request' -or -not [Environment]::Is64BitProcess) {
  throw 'Only the disposable stock Windows x64 pull request job may run this experiment.'
}
$base = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
if (!$base -or ((Get-Item -LiteralPath $base).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
  throw 'Expected a direct stock LocalAppData folder.'
}
$leaf = 'chvm-image-fixture-' + [Guid]::NewGuid().ToString('N')
$root = Join-Path $base $leaf
$bin = Join-Path $root 'images'
$junction = Join-Path $root 'fixture junction'
$build = Join-Path $env:RUNNER_TEMP ('inert held image ' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $bin,$build
try {
  $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
  $msvc = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
  if (!$msvc) { throw 'Expected stock Windows compiler.' }
  $env:CHVM_IMAGE_VCVARS = Join-Path $msvc 'VC\Auxiliary\Build\vcvars64.bat'
  $env:CHVM_IMAGE_BUILD = $build
  $env:CHVM_IMAGE_FIXTURE = $bin
  & cmd.exe /d /c scripts\research\windows-held-image-identity\compile.cmd
  if ($LASTEXITCODE -ne 0) { throw 'Inert fixture compilation failed.' }
  $a = Join-Path $bin 'admitted.exe'
  $b = Join-Path $bin 'alternate.exe'
  $copy = Join-Path $bin 'same bytes different file.exe'
  Copy-Item -LiteralPath $a -Destination $copy
  $hashA = (Get-FileHash -LiteralPath $a -Algorithm SHA256).Hash.ToLowerInvariant()
  $hashB = (Get-FileHash -LiteralPath $b -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($hashA -ceq $hashB -or (Get-FileHash -LiteralPath $copy -Algorithm SHA256).Hash.ToLowerInvariant() -cne $hashA) {
    throw 'Unexpected self-built image identity controls.'
  }
  $null = New-Item -ItemType Junction -Path $junction -Target $bin
  $clock = [Diagnostics.Stopwatch]::StartNew()
  & (Join-Path $build 'observer.exe') $leaf $hashA $hashB
  $elapsed = [Math]::Round($clock.Elapsed.TotalMilliseconds,1)
  if ($LASTEXITCODE -ne 0) { throw "Owned suspended identity check refused ($elapsed ms total)." }
  if ((Get-Content -LiteralPath (Join-Path $root 'admitted.marker') -Raw) -cne 'inert-self-built-fixture' -or
      (Test-Path -LiteralPath (Join-Path $root 'alternate.marker'))) {
    throw 'Expected only the admitted inert execution marker.'
  }
  Write-Output "Owned fixture three-case sequence: $elapsed ms; not launch timing for any browser or packaged helper."
} finally {
  try {
    if (Test-Path -LiteralPath $junction) {
      if (-not ((Get-Item -LiteralPath $junction -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'The disposable junction unexpectedly changed type.'
      }
      [IO.Directory]::Delete($junction)
    }
    Remove-Item -LiteralPath $root -Recurse -Force
  } finally { Remove-Item -LiteralPath $build -Recurse -Force }
}
if ((Test-Path -LiteralPath $root) -or (Test-Path -LiteralPath $build)) { throw 'Owned fixture cleanup incomplete.' }
Write-Output 'No owned worker or fixture was left; no browser executed.'
