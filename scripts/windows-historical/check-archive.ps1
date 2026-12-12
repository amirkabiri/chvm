param([Parameter(Mandatory)][ValidateSet('50', '70')][string] $Milestone)
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ARCH -ne 'X64' -or
    -not [Environment]::Is64BitProcess -or -not $env:RUNNER_TEMP -or -not $env:GITHUB_ENV) {
  throw 'Requires a stock Windows x64 Actions runner.'
}

# Exact official object metadata and independently measured archive/executable hashes.
# Archive staging does not launch either browser; runtime evidence is a separate step.
$pins = @{
  '50' = @{
    key = 'Win/378086/chrome-win32.zip'
    generation = '1456541980243000'
    length = 101316705
    archiveSha = 'e7758d044ce7f126b445750c20f5f01f8310fda78064049ce4eab01293195cac'
    executableSha = 'c816e54018e4632fe4a7a1b350b6b77f04453cb234315da03fe2ba93879d577c'
    machine = 0x014c
    architecture = 'x86'
    version = '50.0.2661.0'
  }
  '70' = @{
    key = 'Win_x64/587811/chrome-win32.zip'
    generation = '1535669834391189'
    length = 136728839
    archiveSha = 'fe5c6fc33db8d69c3270a22d6569fe5e9f2afb24cb0b7a0a451793c521ab6eef'
    executableSha = '1417e4856342a6a2510a3a00a19758499a5416a20d23d2205fbc0d4b4f2a8674'
    machine = 0x8664
    architecture = 'x64'
    version = '70.0.3538.0'
  }
}
$pin = $pins[$Milestone]
$root = Join-Path $env:RUNNER_TEMP ('chvm-win-legacy-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null
"CHVM_WINDOWS_HISTORICAL_ROOT=$root" >> $env:GITHUB_ENV
$zip = Join-Path $root 'chromium.zip'
$uri = "https://storage.googleapis.com/chromium-browser-snapshots/$($pin.key)?generation=$($pin.generation)"
$response = Invoke-WebRequest -Uri $uri -MaximumRedirection 0 -TimeoutSec 90 -OutFile $zip -PassThru
if ($response.StatusCode -ne 200 -or ($response.Headers['x-goog-generation'] -join '') -cne $pin.generation -or
    (Get-Item -LiteralPath $zip).Length -ne $pin.length -or
    (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant() -cne $pin.archiveSha) {
  throw 'The exact official archive did not match its reviewed identity.'
}

$tree = Join-Path $root 'browser'
Expand-Archive -LiteralPath $zip -DestinationPath $tree
$executable = Join-Path $tree 'chrome-win32\chrome.exe'
if ((Get-FileHash -LiteralPath $executable -Algorithm SHA256).Hash.ToLowerInvariant() -cne $pin.executableSha) {
  throw 'Staged chrome.exe did not match its reviewed identity.'
}
$binary = [IO.BinaryReader]::new([IO.File]::OpenRead($executable))
try {
  if ($binary.ReadUInt16() -ne 0x5a4d) { throw 'Missing MZ header' }
  $binary.BaseStream.Position = 0x3c
  $pe = $binary.ReadUInt32()
  if ($pe -lt 64 -or $pe -gt ($binary.BaseStream.Length - 6)) { throw 'Invalid PE offset' }
  $binary.BaseStream.Position = $pe
  if ($binary.ReadUInt32() -ne 0x00004550 -or $binary.ReadUInt16() -ne $pin.machine) { throw 'Unexpected PE architecture' }
} finally {
  $binary.Dispose()
}
$version = [Diagnostics.FileVersionInfo]::GetVersionInfo($executable)
$fileVersion = @($version.FileMajorPart, $version.FileMinorPart, $version.FileBuildPart, $version.FilePrivatePart) -join '.'
$productVersion = @($version.ProductMajorPart, $version.ProductMinorPart, $version.ProductBuildPart, $version.ProductPrivatePart) -join '.'
if ($fileVersion -cne $pin.version -or $productVersion -cne $pin.version) { throw 'Unexpected executable version' }
Write-Output "Archive and staged PE verified: $($pin.version) $($pin.architecture) $($pin.key). No browser executed by this stage."
