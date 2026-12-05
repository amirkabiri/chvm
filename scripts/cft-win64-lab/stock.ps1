param(
  [Parameter(Mandatory = $true)][string]$Lab
)

$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ARCH -ne 'X64') { throw 'Expected a stock Windows x64 GitHub-hosted runner.' }
$version = '158.0.8127.107'
$url = 'https://storage.googleapis.com/chrome-for-testing-public/158.0.8127.107/win64/chrome-win64.zip'
$sha256 = 'd0a7815ae8a34213d3ebf1a212f012b19465d85d2d1518158e3fe27126214337'
$archive = Join-Path $Lab 'chrome.zip'
curl.exe --proto '=https' --tlsv1.2 -fSs --retry 3 --connect-timeout 15 $url -o $archive
if ($LASTEXITCODE -ne 0) { throw 'Could not download the official Chrome for Testing ZIP.' }
$size = (Get-Item -LiteralPath $archive).Length
$hash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
if ($size -ne 215816316 -or $hash -ne $sha256) { throw 'Pinned Windows archive size/SHA-256 mismatch.' }
Expand-Archive -LiteralPath $archive -DestinationPath (Join-Path $Lab 'stock')
$chrome = Join-Path $Lab 'stock/chrome-win64'
$exe = Join-Path $chrome 'chrome.exe'

function Assert-Amd64Pe([string]$Filename) {
  $reader = [System.IO.BinaryReader]::new([System.IO.File]::OpenRead($Filename))
  try {
    if ($reader.ReadUInt16() -ne 0x5a4d) { throw 'Expected a Windows executable.' }
    $reader.BaseStream.Position = 0x3c
    $header = $reader.ReadUInt32()
    if ($header -lt 0x40 -or $header -gt ($reader.BaseStream.Length - 6)) { throw 'Malformed PE header.' }
    $reader.BaseStream.Position = $header
    if ($reader.ReadUInt32() -ne 0x00004550 -or $reader.ReadUInt16() -ne 0x8664) {
      throw 'Expected an AMD64 PE header.'
    }
  } finally {
    $reader.Dispose()
  }
}

$observations = @()
foreach ($name in @('chrome.exe', 'chrome.dll', 'chrome_elf.dll', 'chrome_proxy.exe')) {
  $path = Join-Path $chrome $name
  Assert-Amd64Pe $path
  $signature = Get-AuthenticodeSignature -FilePath $path
  $subject = if ($signature.SignerCertificate) { $signature.SignerCertificate.Subject } else { $null }
  $observations += [pscustomobject]@{
    file = $name
    machine = 'AMD64'
    status = [string]$signature.Status
    signatureType = [string]$signature.SignatureType
    signer = $subject
  }
}
[pscustomobject]@{
  version = $version
  source = $url
  length = $size
  sha256 = $hash
  extraction = 'Windows Expand-Archive'
  authenticode = $observations
} | ConvertTo-Json -Depth 4

# Only for the isolated runtime experiment, not a provider or distribution
# trust criterion: unsigned is allowed; invalid or unexpected signed inputs stop.
$blocked = $observations | Where-Object {
  $_.status -ne 'NotSigned' -and ($_.status -ne 'Valid' -or $_.signer -notmatch '(^|,\s*)CN=Google LLC(,|$)')
}
if ($blocked) { throw 'Unexpected Authenticode result; refusing the isolated runtime probe.' }
Add-Content -LiteralPath $env:GITHUB_ENV -Value "WIN_CFT_EXE=$exe"
