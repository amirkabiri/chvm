param([Parameter(Mandatory=$true)][string]$Path)
$ErrorActionPreference = 'Stop'
$local = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
$expected = Join-Path $local 'chvm-diag-pack-proof-v1\lock'
if (-not [string]::Equals($Path, $expected, [StringComparison]::OrdinalIgnoreCase)) {
  throw 'Lock control refuses unknown path'
}
$item = Get-Item -LiteralPath $expected
if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -ne 0) {
  throw 'Lock control requires previously created empty fixture lock'
}
$stream = [IO.File]::Open($expected, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::ReadWrite)
try {
  $stream.Lock(0,1)
  try {
    [Console]::WriteLine('locked')
    if ([Console]::ReadLine() -ne 'release') { throw 'Expected explicit private fixture release' }
  } finally {
    $stream.Unlock(0,1)
  }
} finally {
  $stream.Dispose()
}
