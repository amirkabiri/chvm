# Native Windows-only packed opt-in, identity, and refusal checks.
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
$chvmTestHome = Join-Path $root 'fresh browser home'
$denyLog = Join-Path $root 'unexpected-network-or-launch'
$denyPreload = Join-Path $root 'deny-network.cjs'
$envNames = @('CHVM_HOME','CHVM_WINDOWS_HISTORICAL_PREVIEW','CHVM_DISABLE_UPDATE_CHECK','CHVM_SMOKE_DENY_LOG',
  'CHVM_SMOKE_ORDINARY_ZIP','CHVM_SMOKE_ORDINARY_TRACE','CHVM_ERROR_REPORTING','NODE_OPTIONS','NO_COLOR','npm_config_cache')
$previous = @{}
foreach ($name in $envNames) { $previous[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
New-Item -ItemType Directory -Path $consumer,$chvmTestHome | Out-Null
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
  $env:CHVM_HOME = $chvmTestHome
  $env:CHVM_DISABLE_UPDATE_CHECK = '1'
  $env:CHVM_SMOKE_DENY_LOG = $denyLog
  $env:CHVM_ERROR_REPORTING = '0'
  $env:CHVM_SMOKE_ORDINARY_ZIP = $null
  $env:CHVM_SMOKE_ORDINARY_TRACE = $null
  $env:NO_COLOR = '1'
  @'
const fs = require('node:fs');
const path = require('node:path');
const child = require('node:child_process');
const { EventEmitter } = require('node:events');
const ordinaryLabel = '70.0.3538.0';
const ordinaryArchive = 'Win_x64/587812/chrome-win.zip';
const metadataUrl = new URL('https://www.googleapis.com/storage/v1/b/chromium-browser-snapshots/o');
metadataUrl.searchParams.set('delimiter', '/');
metadataUrl.searchParams.set('prefix', 'Win_x64/587812/');
metadataUrl.searchParams.set('fields', 'items(kind,mediaLink,metadata,name,size,crc32c,contentEncoding,updated),kind,prefixes,nextPageToken');
const mediaUrl = 'https://storage.googleapis.com/download/storage/v1/b/chromium-browser-snapshots/o/' +
  encodeURIComponent(ordinaryArchive) + '?alt=media';
const trace = (entry) => fs.appendFileSync(process.env.CHVM_SMOKE_ORDINARY_TRACE, entry + '\n');
const fail = () => {
  fs.appendFileSync(process.env.CHVM_SMOKE_DENY_LOG, 'unexpected network or launch\n');
  throw new Error('Unexpected network or browser launch in CLI boundary fixture');
};
globalThis.fetch = async (url) => {
  if (!process.env.CHVM_SMOKE_ORDINARY_ZIP || !process.env.CHVM_SMOKE_ORDINARY_TRACE) return fail();
  const archive = fs.readFileSync(process.env.CHVM_SMOKE_ORDINARY_ZIP);
  if (url === metadataUrl.href) {
    trace('metadata');
    return Response.json({items: [{name: ordinaryArchive, size: String(archive.length), mediaLink: mediaUrl}]});
  }
  if (url === mediaUrl) {
    trace('archive');
    return new Response(archive, {headers: {'content-length': String(archive.length)}});
  }
  return fail();
};
require('node:net').Socket.prototype.connect = fail;
for (const module of [require('node:http'), require('node:https')]) {
  module.request = fail;
  module.get = fail;
}
for (const method of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
  const original = child[method];
  child[method] = function (command, ...args) {
    if (typeof command === 'string' && path.win32.basename(command).toLowerCase() === 'chrome.exe') {
      if (method !== 'spawn' || !process.env.CHVM_SMOKE_ORDINARY_TRACE) return fail();
      const home = fs.realpathSync(process.env.CHVM_HOME);
      const executable = path.win32.join(home, 'installs', ordinaryLabel, 'chrome.exe');
      const profile = path.win32.join(home, 'profiles', ordinaryLabel);
      if (command.toLowerCase() !== executable.toLowerCase() ||
          fs.readFileSync(command, 'utf8').trim() !== 'non-executable ordinary fixture' ||
          args[0]?.length !== 1 || args[0][0].toLowerCase() !== ('--user-data-dir=' + profile).toLowerCase() ||
          args[1]?.detached !== true || args[1]?.stdio !== 'ignore' || args[1]?.shell !== false) return fail();
      trace('ordinary-spawn-double');
      const fixture = new EventEmitter();
      fixture.unref = () => {};
      queueMicrotask(() => fixture.emit('spawn'));
      return fixture;
    }
    return original.call(this, command, ...args);
  };
}
'@ | Set-Content -LiteralPath $denyPreload -Encoding utf8NoBOM
  $nodeArguments = @('--require', $denyPreload)

  function Invoke-Packed([string[]] $Arguments, [bool] $ExpectedFailure = $false) {
    $lines = & node @nodeArguments $bin @Arguments 2>&1
    $code = $LASTEXITCODE
    if (($code -ne 0) -ne $ExpectedFailure) {
      $output = $lines | Out-String
      $category = [regex]::Match($output,'(?i)HTTP [0-9]{3}|content-length|generation|SHA-256|CRC32C|native Windows|install directory|download|unexpected network or browser launch|registry|receipt|package version').Value
      throw "Packed CLI returned an unexpected status for $($Arguments[0]): $code ($category)"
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
  foreach ($query in @('587811','70.0.3538.0','70','70.0','70.0.3538')) {
    if ((Invoke-Packed @('open',$query,'--disable-cors') $true) -notmatch 'must retain normal browser security') {
      throw "The cold preview open guard did not identify $query before download."
    }
  }
  # The normal row owns this label when its revision is different. Prove the
  # packed CLI does an ordinary cold install and dispatches open, without any
  # access to an upstream archive or starting a real/synthetic executable.
  $ordinaryHome = Join-Path $root 'ordinary collision home'
  $zipSource = Join-Path $root 'ordinary zip source'
  $fakeExecutableDirectory = Join-Path $zipSource 'chrome-win'
  $ordinaryZip = Join-Path $root 'ordinary inert.zip'
  $ordinaryTrace = Join-Path $root 'ordinary trace'
  $null = New-Item -ItemType Directory -Path $ordinaryHome,$fakeExecutableDirectory
  Set-Content -LiteralPath (Join-Path $fakeExecutableDirectory 'chrome.exe') -Value 'non-executable ordinary fixture' -Encoding utf8NoBOM
  [IO.Compression.ZipFile]::CreateFromDirectory($zipSource,$ordinaryZip)
  $env:CHVM_HOME = $ordinaryHome
  $catalogPath = Join-Path $ordinaryHome 'available.win_x64.json'
  try {
    Set-Content -LiteralPath $catalogPath -Encoding utf8NoBOM -Value '[{"version":"70.0.3538.0","channel":"Stable","chromium_main_branch_position":587812},{"version":"123.0.0.0","channel":"Stable","chromium_main_branch_position":1234567}]'
    $collision = Invoke-Packed @('ls','--json') | ConvertFrom-Json
    if (@($collision.available).Count -ne 2 -or $collision.available[0].chromium_main_branch_position -ne 587812 -or $collision.available[1].version -cne '123.0.0.0') {
      throw 'The preview displaced an ordinary catalog label or dropped another row.'
    }
    $null = Invoke-Packed @('install','587811') $true
    $env:CHVM_SMOKE_ORDINARY_ZIP = $ordinaryZip
    $env:CHVM_SMOKE_ORDINARY_TRACE = $ordinaryTrace
    $null = Invoke-Packed @('install','70.0.3538.0','--provider','chromium-snapshot')
    $ordinaryRegistry = Join-Path $ordinaryHome 'installed.json'
    $ordinaryRows = Get-Content -LiteralPath $ordinaryRegistry -Raw | ConvertFrom-Json -AsHashtable
    $ordinaryReceipt = $ordinaryRows['70.0.3538.0']
    if ($ordinaryReceipt.revision -cne '587812' -or $ordinaryReceipt.Contains('windowsHistoricalPreview')) {
      throw 'The same-label catalog row did not retain its ordinary install receipt.'
    }
    $null = Invoke-Packed @('open','70.0.3538.0','--provider','chromium-snapshot')
    if (((Get-Content -LiteralPath $ordinaryTrace) -join ',') -cne 'metadata,archive,ordinary-spawn-double') {
      throw 'The same-label ordinary row did not use ordinary metadata, download, and launch dispatch.'
    }

    # A stale ordinary catalog/receipt cannot make the actual reserved build
    # installable or launchable, even after disabling the shell gate.
    Set-Content -LiteralPath $catalogPath -Encoding utf8NoBOM -Value '[{"version":"71.0.0.0","channel":"Stable","chromium_main_branch_position":587811}]'
    $env:CHVM_SMOKE_ORDINARY_ZIP = $null
    $env:CHVM_SMOKE_ORDINARY_TRACE = $null
    $ordinaryReceipt.revision = '587811'
    $ordinaryRows | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $ordinaryRegistry -Encoding utf8NoBOM
    foreach ($gate in @('1','0')) {
      $env:CHVM_WINDOWS_HISTORICAL_PREVIEW = $gate
      $list = Invoke-Packed @('ls','--json') | ConvertFrom-Json
      if (@($list.available).Count -ne 1 -or $list.available[0].version -cne '71.0.0.0') {
        throw 'A reserved-revision collision was overwritten by the preview.'
      }
      foreach ($query in @('71.0.0.0','587811')) {
        if ((Invoke-Packed @('install',$query) $true) -notmatch 'preview revision is reserved') {
          throw 'An ordinary catalog row escaped the reserved revision check.'
        }
      }
      foreach ($query in @('71.0.0.0','70.0.3538.0','587811')) {
        if ((Invoke-Packed @('open',$query) $true) -notmatch 'Install the Windows Chromium 70 preview explicitly|preview is unavailable or not enabled|preview receipt is invalid') {
          throw 'An ordinary catalog row or stale receipt escaped the reserved revision launch check.'
        }
      }
    }
  } finally {
    $env:CHVM_HOME = $chvmTestHome
    $env:CHVM_WINDOWS_HISTORICAL_PREVIEW = '1'
    $env:CHVM_SMOKE_ORDINARY_ZIP = $null
    $env:CHVM_SMOKE_ORDINARY_TRACE = $null
  }
  if (Test-Path -LiteralPath $denyLog) { throw 'An unapproved pin tried to make a network request or spawn a browser.' }

  # Only the initial exact install may request its verified official archive.
  $nodeArguments = @()
  $null = Invoke-Packed @('install','587811')
  $nodeArguments = @('--require', $denyPreload)
  $resolved = Invoke-Packed @('which','587811','--json') | ConvertFrom-Json
  if ($resolved.schemaVersion -ne 1 -or $resolved.provider -cne 'chromium-snapshot' -or
      $resolved.versionLabel -cne '70.0.3538.0' -or $resolved.revision -cne '587811') {
    throw 'The normal lookup did not return the exact reviewed install receipt.'
  }
  $executable = Get-Item -LiteralPath $resolved.executablePath
  $installRoot = [IO.Path]::GetFullPath((Join-Path $chvmTestHome 'installs')).TrimEnd('\') + '\'
  if ($executable.PSIsContainer -or ($executable.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      $executable.Name -ine 'chrome.exe' -or
      -not $executable.FullName.StartsWith($installRoot,[StringComparison]::OrdinalIgnoreCase) -or
      (Get-FileHash -LiteralPath $executable.FullName -Algorithm SHA256).Hash.ToLowerInvariant() -cne
        '1417e4856342a6a2510a3a00a19758499a5416a20d23d2205fbc0d4b4f2a8674') {
    throw 'Normal install did not yield the independently reviewed native AMD64 executable.'
  }
  $null = Invoke-Packed @('install','587811','--provider','chromium-snapshot')
  if ((Invoke-Packed @('which','587811')) -ine $executable.FullName -or
      (Test-Path -LiteralPath $denyLog)) {
    throw 'Warm install/lookup changed paths or attempted a network request.'
  }
  foreach ($provider in @('chrome-for-testing', 'firefox-mozilla')) {
    $null = Invoke-Packed @('install','70.0.3538.0','--provider',$provider) $true
    $null = Invoke-Packed @('which','70.0.3538.0','--provider',$provider,'--json') $true
  }
  foreach ($gate in @('1','0')) {
    $env:CHVM_WINDOWS_HISTORICAL_PREVIEW = $gate
    foreach ($query in @('587811','70.0.3538.0','70')) {
      if ($gate -ceq '1') {
        if ((Invoke-Packed @('open',$query,'--disable-cors') $true) -notmatch 'must retain normal browser security') {
          throw 'An explicit security disable was not rejected.'
        }
      } else {
        $null = Invoke-Packed @('open',$query) $true
      }
    }
  }
  $null = Invoke-Packed @('which','587811','--json') $true

  $env:CHVM_WINDOWS_HISTORICAL_PREVIEW = '1'
  $registry = Join-Path $chvmTestHome 'installed.json'
  $saved = Get-Content -LiteralPath $registry -Raw
  $counterfeit = $saved | ConvertFrom-Json -AsHashtable
  $counterfeit['70.0.3538.0'].Remove('windowsHistoricalPreview')
  $counterfeit | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $registry -Encoding utf8NoBOM
  $null = Invoke-Packed @('which','587811') $true
  $null = Invoke-Packed @('install','587811') $true
  $null = Invoke-Packed @('open','70.0.3538.0') $true
  Set-Content -LiteralPath $registry -Encoding utf8NoBOM -Value $saved
  $fileStream = [IO.File]::Open($executable.FullName,[IO.FileMode]::Append,[IO.FileAccess]::Write)
  try { $fileStream.WriteByte(0) } finally { $fileStream.Dispose() }
  $null = Invoke-Packed @('which','587811') $true
  $null = Invoke-Packed @('install','587811') $true

  if (Test-Path -LiteralPath $denyLog) { throw 'An offline refusal tried to reach the network or spawn Chromium.' }
  Write-Output 'Packed M70 native Windows: exact opt-in, ordinary same-label dispatch (inert), reserved revision refusal, provider precedence, managed install/lookup, warm offline lookup, cold or disabled/unsafe open refusal, counterfeit receipt and executable rejection passed. Warm enabled native launch is covered by the separate production-pack workflow; no browser executed in this install-only fixture.'

} finally {
  foreach ($name in $envNames) { [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process') }
  if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
