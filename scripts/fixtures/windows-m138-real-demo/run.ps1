# Fixture-only staging on a disposable, repository-owned Actions Windows VM.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if (-not $IsWindows -or $env:RUNNER_ARCH -cne 'X64' -or $env:GITHUB_ACTIONS -cne 'true' -or
    $env:GITHUB_REPOSITORY -cne 'amirkabiri/chvm' -or $env:GITHUB_EVENT_NAME -cne 'pull_request' -or
    $env:GITHUB_HEAD_REF -cne 'test/readme-live-terminal-138' -or $env:SystemRoot -ine 'C:\Windows') {
  throw 'Only the disposable Windows demo pull-request runner may proceed.'
}
$root = Join-Path $env:RUNNER_TEMP ('chvm-m138-stage-' + [Guid]::NewGuid().ToString('N'))
$consumer = Join-Path $root 'consumer'
$evidence = Join-Path $env:RUNNER_TEMP 'chvm-m138-demo-evidence'
$env:CHVM_HOME = Join-Path $root 'browser-home'
$env:CHVM_DISABLE_UPDATE_CHECK = '1'
$env:CHVM_ERROR_REPORTING = '0'
$env:NO_COLOR = '1'
$env:NODE_OPTIONS = $null
$env:npm_config_registry = 'https://registry.npmjs.org/'
$env:npm_config_ignore_scripts = 'true'
$env:npm_config_cache = Join-Path $root 'npm-cache'
$null = New-Item -ItemType Directory -Path $root,$consumer,$evidence
$env:CHVM_DEMO_STAGE = $root
$env:CHVM_DEMO_EVIDENCE = $evidence
$programFiles = [Environment]::GetFolderPath('ProgramFiles')
$mintty = Join-Path $programFiles 'Git\usr\bin\mintty.exe'
$bash = Join-Path $programFiles 'Git\usr\bin\bash.exe'
foreach ($program in @($mintty,$bash)) {
  $item = Get-Item -LiteralPath $program -Force
  if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Stock Git PTY program did not qualify.'
  }
}
$env:USERPROFILE = $root
$env:HOME = $root
$env:MSYS = 'enable_pcon'
$terminalPath = (Join-Path $PSScriptRoot 'terminal.sh').Replace('\','/')
$terminalConfig = Join-Path $root 'mintty-config'
[IO.File]::WriteAllText($terminalConfig, '')
$recorder = Join-Path $root 'terminal-capture.exe'
$dotnet = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $dotnet /nologo /platform:x64 /target:exe /r:System.Drawing.dll "/out:$recorder" (Join-Path $PSScriptRoot 'terminal-capture.cs')
if ($LASTEXITCODE -ne 0) { throw 'Terminal capture compiler refused.' }
function Start-TestTerminal([string[]]$mode) {
  $env:CHVM_DEMO_TITLE = 'chvm demo ' + [Guid]::NewGuid().ToString('N')
  $options = [Diagnostics.ProcessStartInfo]::new($mintty)
  $options.UseShellExecute = $false
  $options.WorkingDirectory = $root
  foreach ($arg in @('--nodaemon','--class','CHVMLivePTY','--Title',$env:CHVM_DEMO_TITLE,
                     '--size','82,24','--window','normal','-c',$terminalConfig,
                     '--exec',$bash,'--noprofile','--norc',$terminalPath) + $mode) {
    $options.ArgumentList.Add($arg)
  }
  $process = [Diagnostics.Process]::Start($options)
  if ($null -eq $process -or $process.Id -le 0) { throw 'No owned PTY GUI process.' }
  $env:CHVM_DEMO_TERMINAL_PID = [string]$process.Id
  return $process
}
$probe = Start-TestTerminal @('--probe')
try {
  & $recorder --probe
  if ($LASTEXITCODE -ne 0) { throw "Stock owned MinTTY did not visibly render the live PTY marker (exit $LASTEXITCODE)." }
} finally {
  # Only the exact process launched above; teardown must precede real capture.
  if (-not $probe.HasExited) { $probe.Kill(); $probe.WaitForExit() }
  $probe.Dispose()
}


$version = '1.20.5'
$revision = '1465706'
$label = '138.0.7204.185'
$zipUrl = 'https://storage.googleapis.com/chromium-browser-snapshots/Win_x64/1465706/chrome-win.zip?generation=1748312767692519'
$zipHash = '26237e603d68f909f2ba62162a30c51fa1ba94683ca61358e5489b0a08461bc2'
$packageIntegrity = 'sha512-dF2ohcmbhCPoUc59WIgOYzBL77b714DFAm8TL4caXb3YXpQCNJum0teVHYgfz/jiWzsiZqyMTEYWoOkKc3UpbA=='
$zip = Join-Path $root 'official-win-x64.zip'
$curl = Join-Path $env:SystemRoot 'System32\curl.exe'
& $curl --fail --silent --show-error --max-time 100 --proto '=https' --output $zip $zipUrl
if ($LASTEXITCODE -ne 0 -or (Get-Item -LiteralPath $zip).Length -ne 296108021 -or
    (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ine $zipHash) {
  throw 'Could not independently verify the exact official Chromium archive.'
}

Set-Content -LiteralPath (Join-Path $consumer 'package.json') -Encoding utf8NoBOM -Value '{"private":true}'
Push-Location $consumer
try {
  $raw = npm pack "chvm@$version" --ignore-scripts --json --pack-destination $root
  if ($LASTEXITCODE -ne 0) { throw 'Could not download the published CLI.' }
  $pack = @(($raw -join [Environment]::NewLine) | ConvertFrom-Json)
  if ($pack.Count -ne 1 -or $pack[0].name -cne 'chvm' -or $pack[0].version -cne $version -or
      $pack[0].filename -cne "chvm-$version.tgz") { throw 'Wrong published CLI identity.' }
  $tarball = Join-Path $root $pack[0].filename
  $bytes = [Convert]::FromHexString((Get-FileHash -LiteralPath $tarball -Algorithm SHA512).Hash)
  if (('sha512-' + [Convert]::ToBase64String($bytes)) -cne $packageIntegrity) {
    throw 'Published CLI bytes differ from the independently verified package.'
  }
  npm install --offline --ignore-scripts --no-audit --no-fund --no-save --no-package-lock $tarball | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Could not install the sealed CLI offline.' }
} finally { Pop-Location }

$cli = Join-Path $consumer 'node_modules\chvm\dist\cli.cjs'
if ((& node $cli --version) -cne $version -or $LASTEXITCODE -ne 0) { throw 'Wrong CLI version.' }
& node $cli update | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not refresh the snapshot catalog.' }
$catalogPath = Join-Path $env:CHVM_HOME 'available.win_x64.json'
$catalog = Get-Content -LiteralPath $catalogPath -Raw | ConvertFrom-Json
$major = @($catalog | Where-Object { $_.version -like '138.*' })
if ($major.Count -ne 1 -or $major[0].version -cne $label -or
    [string]$major[0].chromium_main_branch_position -cne $revision -or
    @($catalog | Where-Object { $_.version -eq '138' -or $_.chromium_main_branch_position -eq 138 }).Count -ne 0) {
  throw 'The major selector no longer implies the exact audited snapshot.'
}

# The demo uses a fresh home. Show actual ls output for the small excerpt that
# includes the audited major; all chosen rows are unmodified public catalog rows.
$excerpt = @($catalog | Where-Object { $_.version -match '^(137|138|139)\.' })
if ($excerpt.Count -lt 2 -or $excerpt.Count -gt 9) { throw 'Unexpected catalog excerpt.' }
[IO.File]::WriteAllText($catalogPath, (ConvertTo-Json -InputObject $excerpt -Depth 16))
$env:CHVM_DEMO_CLI = $cli
$terminal = Start-TestTerminal @()
$rec = Start-Process -FilePath $recorder -NoNewWindow -PassThru
$ready = Join-Path $root 'install.ready'
$until = [DateTime]::UtcNow.AddMinutes(4)
while (-not (Test-Path -LiteralPath $ready)) {
  if ($rec.HasExited -or [DateTime]::UtcNow -gt $until) {
    $code = if ($rec.HasExited) { $rec.ExitCode } else { -1 }
    $flags = @('shot-ls','done-ls','shot-install','done-install','shot-installed','done-installed') |
      ForEach-Object { Test-Path -LiteralPath (Join-Path $root $_) }
    throw "Owned terminal readiness did not qualify: recorderCode=$code; launcherExited=$($terminal.HasExited); stageFlags=$($flags -join ',')"
  }
  Start-Sleep -Milliseconds 200
}

$selection = ((& node $cli which $revision --json) | ConvertFrom-Json)
$image = Join-Path $env:CHVM_HOME "installs\$label\chrome.exe"
$installed = Split-Path -Path $image -Parent
if ($LASTEXITCODE -ne 0 -or $selection.provider -cne 'chromium-snapshot' -or
    $selection.versionLabel -cne $label -or [string]$selection.revision -cne $revision -or
    $selection.executablePath -ine $image) { throw 'Installed receipt does not match the audited browser.' }

# Compare each installed file against the pinned official archive, without
# extracting the independent archive. Reject reparse points and extras.
$entries = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$images = [Collections.Generic.List[string]]::new()
foreach ($path in @($env:CHVM_HOME,(Join-Path $env:CHVM_HOME 'installs'),$installed)) {
  $item = Get-Item -LiteralPath $path -Force
  if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Browser staging ancestry is redirected.'
  }
}
$installedItems = @(Get-ChildItem -LiteralPath $installed -Recurse -Force)
if (@($installedItems | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }).Count -ne 0 -or
    @($installedItems | Where-Object { -not $_.PSIsContainer }).Count -ne 90) {
  throw 'Unexpected installed browser inventory.'
}
$archive = [IO.Compression.ZipFile]::OpenRead($zip)
try {
  if ($archive.Entries.Count -ne 90) { throw 'Unexpected archive file count.' }
  foreach ($member in $archive.Entries) {
    if ($member.FullName -cnotmatch '^chrome-win/[A-Za-z0-9_. /-]+$') { throw 'Unexpected ZIP member name.' }
    $relative = $member.FullName.Substring(11)
    if ($relative.Split('/') | Where-Object { -not $_ -or $_ -in '.', '..' -or $_ -match '[ .]$' }) {
      throw 'Unexpected ZIP member component.'
    }
    if (-not $entries.Add($relative)) { throw 'Case-alias in the exact ZIP.' }
    $path = Join-Path $installed ($relative.Replace('/', '\'))
    if (-not $path.StartsWith($installed + '\', [StringComparison]::OrdinalIgnoreCase)) {
      throw 'ZIP member resolved outside the browser directory.'
    }
    $item = Get-Item -LiteralPath $path -Force
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $item.Length -ne $member.Length) { throw 'Installed file does not match pinned member metadata.' }
    $stream = $member.Open()
    try {
      if ((Get-FileHash -InputStream $stream -Algorithm SHA256).Hash -cne
          (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash) {
        throw 'Installed file differs from pinned archive bytes.'
      }
    } finally { $stream.Dispose() }
    if ($item.Extension -ieq '.exe') { $images.Add($item.FullName) }
  }
} finally { $archive.Dispose() }
if ($images.Count -ne 8 -or $images -inotcontains $image) { throw 'Unexpected browser executable set.' }
Write-Host 'Verified the published CLI, exact major selection and all 90 official browser files.'

$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$capture = Join-Path $root 'capture-owned-client.exe'
$source = (Get-Item -LiteralPath (Join-Path $PSScriptRoot 'capture.cs')).FullName
& $compiler /nologo /platform:x64 /target:exe /r:System.Drawing.dll "/out:$capture" $source
if ($LASTEXITCODE -ne 0) { throw 'Could not compile the owned-window capturer.' }

# The only external canary is a stock curl copy. The browser is never pointed
# at a public URL, and the control carries no credentials.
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
$added = [Collections.Generic.List[string]]::new()
$browserPhase = $false
try {
  foreach ($program in @($control) + $images) {
    $name = 'ChvmM138Demo-' + [Guid]::NewGuid().ToString('N')
    $added.Add($name)
    $null = New-NetFirewallRule -Name $name -DisplayName $name -Program $program -Direction Outbound -Action Block -Enabled True -Profile Any -RemoteAddress Any
    $rule = Get-NetFirewallRule -PolicyStore ActiveStore -Name $name
    $filter = @($rule | Get-NetFirewallAddressFilter)
    if ($rule.Enabled -ne 'True' -or $rule.Direction -ne 'Outbound' -or $rule.Action -ne 'Block' -or
        $rule.PrimaryStatus -ne 'OK' -or ($rule | Get-NetFirewallApplicationFilter).Program -ine $program -or
        $filter.Count -ne 1 -or @($filter[0].RemoteAddress).Count -ne 1 -or
        $filter[0].RemoteAddress -ne 'Any') {
      throw 'An exact-image outbound deny was not active with the expected coverage.'
    }
  }
  & $control @controlArgs
  if ($LASTEXITCODE -notin @(7,28)) { throw 'External inert control did not fail under active denies.' }
  Write-Host 'Inert external control was reachable before and blocked under active per-image denies.'
  $browserPhase = $true
  & node (Join-Path $PSScriptRoot 'observe.mjs') $root $cli $image $control $capture $evidence
  if ($LASTEXITCODE -ne 0) { throw 'No qualified local browser capture.' }
  if (-not $rec.WaitForExit(18000) -or $rec.ExitCode -ne 0) { throw 'No owned terminal frame sequence.' }
} finally {
  if ($browserPhase) {
    $live = @(Get-Process -ErrorAction Stop | Where-Object { $_.Path -and $images -icontains $_.Path })
    foreach ($process in $live) {
      Stop-Process -InputObject $process -Force -ErrorAction Stop
      if (-not $process.WaitForExit(3000)) { throw 'An owned image did not exit after capture.' }
    }
    if (@(Get-Process -ErrorAction Stop | Where-Object { $_.Path -and $images -icontains $_.Path }).Count -ne 0) {
      throw 'An owned image remains; retaining restrictive rules until VM teardown.'
    }
  }
  foreach ($name in $added) {
    $rule = Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue
    if ($rule) { Remove-NetFirewallRule -Name $name -ErrorAction Stop }
  }
}
