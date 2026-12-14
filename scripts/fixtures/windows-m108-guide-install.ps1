# Install-only evidence on a disposable repo-owned runner. Browser files are data.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if (-not $IsWindows -or $env:RUNNER_ARCH -cne 'X64' -or $env:GITHUB_ACTIONS -cne 'true' -or
    $env:GITHUB_REPOSITORY -cne 'amirkabiri/chvm' -or $env:GITHUB_EVENT_NAME -cne 'pull_request' -or
    $env:GITHUB_HEAD_REF -cne 'test/windows-m108-guide-install' -or $env:SystemRoot -ine 'C:\Windows') {
  throw 'Expected the disposable Windows x64 guide qualification job.'
}

$root = Join-Path $env:RUNNER_TEMP ('chvm-m108-guide-' + [Guid]::NewGuid().ToString('N'))
$consumer = Join-Path $root 'consumer'
$browserHome = Join-Path $root 'browser-home'
$env:CHVM_HOME = $browserHome
$env:CHVM_ERROR_REPORTING = '0'
$env:CHVM_DISABLE_UPDATE_CHECK = '1'
$env:NO_COLOR = '1'
$env:NODE_OPTIONS = $null
$env:npm_config_registry = 'https://registry.npmjs.org/'
$env:npm_config_ignore_scripts = 'true'
$env:npm_config_cache = Join-Path $root 'npm-cache'
$null = New-Item -ItemType Directory -Path $consumer, $browserHome

$version = '1.16.1'
$revision = '1048383'
$label = '108.0.5306.0'
$generation = '1663421320473480'
$zipUrl = "https://storage.googleapis.com/chromium-browser-snapshots/Win_x64/$revision/chrome-win.zip?generation=$generation"
$zipHash = 'd3b31da43c035190d532f91298506ba64896ff24a19184233fa6b9194bce9b82'
$npmIntegrity = 'sha512-gd69I//wOVQlwz+v8TuiVk6TFQMlqd329JVjQQPdkj26R3ttiQ38vtLKVCf9qd9lp67B0P5lkvcSmVxYZLgWJw=='
$expectedImages = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
foreach ($name in @('chrome.exe','chrome_proxy.exe','chrome_pwa_launcher.exe','elevation_service.exe',
                    'interactive_ui_tests.exe','notification_helper.exe')) { $null = $expectedImages.Add($name) }

function Assert-PlainItem($item) {
  if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType) {
    throw 'Fixture contains a redirected or linked item.'
  }
}

function Assert-PlainDirectoryChain([string] $path) {
  $directory = [IO.DirectoryInfo]::new($path)
  while ($null -ne $directory) {
    $item = Get-Item -LiteralPath $directory.FullName -Force
    Assert-PlainItem $item
    if (-not $item.PSIsContainer) { throw 'Fixture ancestry is not a plain directory chain.' }
    $directory = $directory.Parent
  }
}

Assert-PlainDirectoryChain $root
$zip = Join-Path $root 'official-win-x64.zip'
$headers = Join-Path $root 'official.headers'
& (Join-Path $env:SystemRoot 'System32\curl.exe') --fail --silent --show-error --max-time 100 --proto '=https' --dump-header $headers --output $zip $zipUrl
if ($LASTEXITCODE -ne 0 -or (Get-Item -LiteralPath $zip).Length -ne 199785786 -or
    (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ine $zipHash) {
  throw 'Official Chromium archive did not match the pinned bytes.'
}
$generationHeader = @(Get-Content -LiteralPath $headers | Where-Object { $_ -imatch '^x-goog-generation:' })
if ($generationHeader.Count -ne 1 -or $generationHeader[0] -inotmatch "^x-goog-generation:\s*$generation\s*$") {
  throw 'Official archive did not report the pinned object generation.'
}

Set-Content -LiteralPath (Join-Path $consumer 'package.json') -Encoding utf8NoBOM -Value '{"private":true}'
Push-Location $consumer
try {
  $raw = npm pack "chvm@$version" --ignore-scripts --json --pack-destination $root
  if ($LASTEXITCODE -ne 0) { throw 'Could not fetch the published guide CLI.' }
  $pack = @(($raw -join [Environment]::NewLine) | ConvertFrom-Json)
  if ($pack.Count -ne 1 -or $pack[0].name -cne 'chvm' -or $pack[0].version -cne $version -or
      $pack[0].filename -cne "chvm-$version.tgz") { throw 'Unexpected CLI package identity.' }
  $tarball = Join-Path $root $pack[0].filename
  $digest = [Convert]::FromHexString((Get-FileHash -LiteralPath $tarball -Algorithm SHA512).Hash)
  if (('sha512-' + [Convert]::ToBase64String($digest)) -cne $npmIntegrity) {
    throw 'The guide CLI tarball did not match its published integrity.'
  }
  npm install --offline --ignore-scripts --no-audit --no-fund --no-save --no-package-lock $tarball | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Offline installation of the pinned CLI failed.' }
} finally { Pop-Location }

$cli = Join-Path $consumer 'node_modules\chvm\dist\cli.cjs'
if ((& node $cli --version) -cne $version -or $LASTEXITCODE -ne 0) { throw 'Wrong installed CLI version.' }
& node $cli update | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not refresh the snapshot catalog.' }
& node $cli install $revision | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not install the exact guide revision.' }
$receiptText = & node $cli which $revision --json
if ($LASTEXITCODE -ne 0) { throw 'Could not resolve the installed receipt.' }
$receipt = $receiptText | ConvertFrom-Json
$installed = Join-Path $browserHome "installs\$label"
$image = Join-Path $installed 'chrome.exe'
if ($receipt.schemaVersion -ne 1 -or $receipt.provider -cne 'chromium-snapshot' -or
    $receipt.versionLabel -cne $label -or [string]$receipt.revision -cne $revision -or
    $receipt.executablePath -ine $image) {
  throw 'The installed receipt did not identify the expected image and revision.'
}
Assert-PlainDirectoryChain $installed

# Index the independently pinned ZIP without extraction. Reject unexpected
# member names and case aliases before traversing the installed tree.
$archive = [IO.Compression.ZipFile]::OpenRead($zip)
try {
  $entries = [Collections.Generic.Dictionary[string,IO.Compression.ZipArchiveEntry]]::new([StringComparer]::Ordinal)
  $aliases = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $dirs = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  $images = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  if ($archive.Entries.Count -ne 84) { throw 'Official ZIP did not have the pinned file count.' }
  foreach ($member in $archive.Entries) {
    if ($member.FullName -cnotmatch '^chrome-win/[A-Za-z0-9_. /-]+$' -or
        (($member.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000) {
      throw 'Unexpected ZIP entry name or type.'
    }
    $relative = $member.FullName.Substring(11)
    $parts = @($relative.Split('/'))
    if (@($parts | Where-Object { -not $_ -or $_ -in '.', '..' -or $_ -match '[ .]$' -or
        $_ -imatch '^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)' }).Count -ne 0 -or
        -not $aliases.Add($relative)) { throw 'ZIP contains an unsafe path component or a case alias.' }
    for ($i = 1; $i -lt $parts.Count; $i++) { $null = $dirs.Add(($parts[0..($i - 1)] -join '/')) }
    $entries.Add($relative, $member)
    if ($relative.EndsWith('.exe', [StringComparison]::OrdinalIgnoreCase)) { $null = $images.Add($relative) }
  }
  if (-not $images.SetEquals($expectedImages)) { throw 'Official ZIP executable set did not match the six pinned names.' }

  # Enumerate one level at a time; never descend into an unchecked directory.
  $pending = [Collections.Generic.Queue[string]]::new()
  $pending.Enqueue($installed)
  $verified = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  $verifiedDirs = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  while ($pending.Count -ne 0) {
    $directory = $pending.Dequeue()
    foreach ($item in @(Get-ChildItem -LiteralPath $directory -Force)) {
      Assert-PlainItem $item
      if (-not $item.FullName.StartsWith($installed + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Installed member resolved outside the qualified tree.'
      }
      $relative = $item.FullName.Substring($installed.Length + 1).Replace('\', '/')
      if ($item.PSIsContainer) {
        if (-not $dirs.Contains($relative) -or -not $verifiedDirs.Add($relative)) {
          throw 'Unexpected, aliased, or duplicate installed directory.'
        }
        $pending.Enqueue($item.FullName)
        continue
      }
      if (-not $entries.ContainsKey($relative) -or -not $verified.Add($relative)) {
        throw 'Unexpected, aliased, or duplicate installed file.'
      }
      $member = $entries[$relative]
      $actual = [IO.File]::Open($item.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
      try {
        if ($actual.Length -ne $member.Length) { throw "Installed member size differs: $relative" }
        $expect = $member.Open()
        try {
          $actualHash = (Get-FileHash -InputStream $actual -Algorithm SHA256).Hash
          if ($actualHash -cne (Get-FileHash -InputStream $expect -Algorithm SHA256).Hash) {
            throw "Installed member SHA-256 differs: $relative"
          }
          if ($images.Contains($relative)) { Write-Host "Verified inert executable file: $relative SHA-256 $actualHash" }
        } finally { $expect.Dispose() }
      } finally { $actual.Dispose() }
    }
  }
  if ($verified.Count -ne 84 -or -not $verifiedDirs.SetEquals($dirs)) {
    throw 'Installed directory or file inventory is incomplete.'
  }
  Write-Host "Install-only: chvm@$version revision $revision matched all $($verified.Count) files and $($images.Count) executable paths."
  Write-Host 'No browser executable was launched and no host policy was modified.'
} finally { $archive.Dispose() }
