$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if (-not $IsWindows -or $env:RUNNER_ARCH -cne 'X64' -or $env:GITHUB_ACTIONS -cne 'true' -or
    $env:GITHUB_REPOSITORY -cne 'amirkabiri/chvm' -or $env:GITHUB_HEAD_REF -cne 'test/readme-conpty-inert' -or
    $env:GITHUB_EVENT_NAME -cne 'pull_request') { throw 'Not the owned inert capture runner.' }
$root = Join-Path $env:RUNNER_TEMP ('chvm-conpty-inert-' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $root
$env:npm_config_ignore_scripts = 'true'
$env:npm_config_registry = 'https://registry.npmjs.org/'
$env:npm_config_cache = Join-Path $root 'npm-cache'
$packed = npm pack '@xterm/xterm@5.5.0' --ignore-scripts --json --pack-destination $root
if ($LASTEXITCODE -ne 0) { throw 'Pinned terminal viewer acquisition failed.' }
$pack = @(($packed -join [Environment]::NewLine) | ConvertFrom-Json)
if ($pack.Count -ne 1 -or $pack[0].name -cne '@xterm/xterm' -or $pack[0].version -cne '5.5.0' -or
    $pack[0].filename -cne 'xterm-xterm-5.5.0.tgz' -or
    $pack[0].integrity -cne 'sha512-hqJHYaQb5OptNunnyAnkHyM8aCjZ1MEIDTQu1iIbbTD/xops91NB5yq1ZK/dC2JDbVWtF23zUtl9JE2NqwT87A==') {
  throw 'Pinned terminal viewer metadata did not match trusted public bytes.'
}
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$fixture = Join-Path $root 'inert-pty.exe'
& $compiler /nologo /platform:x64 /target:exe "/out:$fixture" (Join-Path $PSScriptRoot 'inert-pty.cs')
if ($LASTEXITCODE -ne 0) { throw 'ConPTY inert shell compiler refused.' }

# Current stock browser is the loopback-only viewer, not the browser under test.
$browser = Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'
$browserRoot = Split-Path $browser
$profiles = @(Get-NetFirewallProfile -PolicyStore ActiveStore)
if ($profiles.Count -ne 3 -or @($profiles | Where-Object Enabled -ne 'True').Count -ne 0) {
  throw 'Stock runner firewall must be active before booting the viewer.'
}
$images = @(Get-ChildItem -LiteralPath $browserRoot -File -Recurse -Filter '*.exe')
if ($images.Count -lt 1 -or $images.Count -gt 25 -or $images.FullName -inotcontains $browser) { throw 'Unexpected stock viewer image inventory.' }
foreach ($image in $images) {
  if ($image.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Viewer executable was redirected.' }
  $name = 'ChvmInertConPty-' + [Guid]::NewGuid().ToString('N')
  $null = New-NetFirewallRule -Name $name -DisplayName $name -Program $image.FullName -Direction Outbound -Action Block -Enabled True -Profile Any -RemoteAddress Any
  $rule = Get-NetFirewallRule -PolicyStore ActiveStore -Name $name
  $address = @($rule | Get-NetFirewallAddressFilter)
  if ($rule.Enabled -ne 'True' -or $rule.Direction -ne 'Outbound' -or $rule.Action -ne 'Block' -or
      $rule.PrimaryStatus -ne 'OK' -or ($rule | Get-NetFirewallApplicationFilter).Program -ine $image.FullName -or
      $address.Count -ne 1 -or @($address[0].RemoteAddress).Count -ne 1 -or $address[0].RemoteAddress -ne 'Any') {
    throw 'A viewer outbound deny did not take effect.'
  }
}
# Keep these restrictive fixture rules until disposable runner teardown.
& node (Join-Path $PSScriptRoot 'proof.mjs') $root (Join-Path $root 'xterm-xterm-5.5.0.tgz') $browser $fixture
if ($LASTEXITCODE -ne 0) { throw 'No bounded inert live terminal evidence was produced.' }
