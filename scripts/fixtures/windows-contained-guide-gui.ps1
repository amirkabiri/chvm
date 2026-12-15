# Qualification only: fixed two-version guide replay on a disposable repo-owned runner.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if (-not $IsWindows -or $env:RUNNER_ARCH -cne 'X64' -or $env:GITHUB_ACTIONS -cne 'true' -or
    $env:GITHUB_REPOSITORY -cne 'amirkabiri/chvm' -or $env:GITHUB_EVENT_NAME -cne 'pull_request' -or
    $env:GITHUB_HEAD_REF -cne 'test/windows-guide-contained-gui' -or $env:GITHUB_RUN_ATTEMPT -cne '1' -or $env:SystemRoot -ine 'C:\Windows') {
  throw 'Expected the disposable Windows x64 guide qualification job.'
}

$root = Join-Path $env:RUNNER_TEMP ('chvm-contained-guide-' + [Guid]::NewGuid().ToString('N'))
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
$npmIntegrity = 'sha512-gd69I//wOVQlwz+v8TuiVk6TFQMlqd329JVjQQPdkj26R3ttiQ38vtLKVCf9qd9lp67B0P5lkvcSmVxYZLgWJw=='
$pins = @(
  @{ Revision='1048383'; Label='108.0.5306.0'; Generation='1663421320473480'; Bytes=199785786;
     Sha='d3b31da43c035190d532f91298506ba64896ff24a19184233fa6b9194bce9b82'; Files=84; Executables=6 },
  @{ Revision='1465706'; Label='138.0.7204.185'; Generation='1748312767692519'; Bytes=296108021;
     Sha='26237e603d68f909f2ba62162a30c51fa1ba94683ca61358e5489b0a08461bc2'; Files=90; Executables=8 }
)
$expectedImages = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
foreach ($name in @('chrome.exe','chrome_proxy.exe','chrome_pwa_launcher.exe','elevation_service.exe',
                    'interactive_ui_tests.exe','notification_helper.exe')) { $null = $expectedImages.Add($name) }
$allImages = [Collections.Generic.List[string]]::new()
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

$curl = Join-Path $env:SystemRoot 'System32\curl.exe'
foreach ($pin in $pins) {
  $revision = $pin.Revision
  $label = $pin.Label
  $generation = $pin.Generation
  $zipHash = $pin.Sha
  $zipUrl = "https://storage.googleapis.com/chromium-browser-snapshots/Win_x64/$revision/chrome-win.zip?generation=$generation"
Assert-PlainDirectoryChain $root
$zip = Join-Path $root "official-$revision-win-x64.zip"
$headers = Join-Path $root 'official-$revision.headers'
& (Join-Path $env:SystemRoot 'System32\curl.exe') --fail --silent --show-error --max-time 100 --proto '=https' --dump-header $headers --output $zip $zipUrl
if ($LASTEXITCODE -ne 0 -or (Get-Item -LiteralPath $zip).Length -ne $pin.Bytes -or
    (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ine $zipHash) {
  throw 'Official Chromium archive did not match the pinned bytes.'
}
$generationHeader = @(Get-Content -LiteralPath $headers | Where-Object { $_ -imatch '^x-goog-generation:' })
if ($generationHeader.Count -ne 1 -or $generationHeader[0] -inotmatch "^x-goog-generation:\s*$generation\s*$") {
  throw 'Official archive did not report the pinned object generation.'
}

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
  if ($archive.Entries.Count -ne $pin.Files) { throw 'Official ZIP did not have the pinned file count.' }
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
  if ($images.Count -ne $pin.Executables -or -not $images.Contains('chrome.exe') -or
      ($revision -eq '1048383' -and -not $images.SetEquals($expectedImages))) { throw 'Unexpected executable set.' }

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
  if ($verified.Count -ne $pin.Files -or -not $verifiedDirs.SetEquals($dirs)) {
    throw 'Installed directory or file inventory is incomplete.'
  }
  foreach ($relative in $images) {
    $allImages.Add((Join-Path $installed ($relative.Replace('/','\'))))
  }
  Write-Host "Verified $($verified.Count) files and $($images.Count) executable paths for revision $revision."
} finally { $archive.Dispose() }
}
if ($allImages.Count -ne 14) { throw 'Incomplete executable inventory.' }
$control = Join-Path $root 'inert-network-control.exe'
Copy-Item -LiteralPath $curl -Destination $control
$publicHost = 'storage.googleapis.com'
$address = @(Resolve-DnsName -Name $publicHost -Type A | Where-Object IPAddress |
             Select-Object -ExpandProperty IPAddress)[0]
if (-not $address -or ([Net.IPAddress]::Parse($address)).AddressFamily -ne 'InterNetwork' -or
    $address.StartsWith('127.')) { throw 'Missing external inert control address.' }
$controlArgs = @('--silent','--output','NUL','--fail','--head','--max-time','8','--connect-timeout','5',
                 '--noproxy','*','--resolve',($publicHost + ':443:' + $address),$zipUrl)
& $control @controlArgs
if ($LASTEXITCODE -ne 0) { throw 'External inert control was not reachable before adding its deny.' }

$profiles = @(Get-NetFirewallProfile -PolicyStore ActiveStore)
if ($profiles.Count -ne 3 -or @($profiles | Where-Object Enabled -ne 'True').Count -ne 0) {
  throw 'The runner firewall must be active on all profiles.'
}

foreach ($program in @($control) + $allImages.ToArray()) {
  $name = 'ChvmGuideGui-' + [Guid]::NewGuid().ToString('N')
  $null = New-NetFirewallRule -Name $name -DisplayName $name -Program $program -Direction Outbound -Action Block -Enabled True -Profile Any -RemoteAddress Any
  $rule = Get-NetFirewallRule -PolicyStore ActiveStore -Name $name
  $filter = @($rule | Get-NetFirewallAddressFilter)
  if ($rule.Enabled -ne 'True' -or $rule.Direction -ne 'Outbound' -or $rule.Action -ne 'Block' -or
      $rule.PrimaryStatus -ne 'OK' -or ($rule | Get-NetFirewallApplicationFilter).Program -ine $program -or
      $filter.Count -ne 1 -or @($filter[0].RemoteAddress).Count -ne 1 -or $filter[0].RemoteAddress -ne 'Any') {
    throw 'Exact-image outbound deny did not activate.'
  }
}
& $control @controlArgs
if ($LASTEXITCODE -notin @(7,28)) { throw 'External inert control did not fail under active denies.' }
# Keep denies active until the disposable runner is destroyed, including on error.
$env:CHVM_GUIDE_GUI_CONTROL = $control
$pkg = Join-Path $consumer 'node_modules\chvm'
foreach ($pin in $pins) {
  & node 'scripts/check-interactive-open.mjs' $pkg $pin.Revision $browserHome
  if ($LASTEXITCODE -ne 0) { throw 'Guide GUI qualification failed.' }
  if (@(Get-Process -ErrorAction Stop | Where-Object { $_.Path -and $allImages -icontains $_.Path }).Count -ne 0) {
    throw 'Owned browser images remain under containment; next lane refused.'
  }
}