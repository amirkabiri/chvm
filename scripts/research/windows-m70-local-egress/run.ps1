$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$false
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:GITHUB_REPOSITORY -cne 'amirkabiri/chvm' -or
    $env:GITHUB_EVENT_NAME -cne 'pull_request' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:RUNNER_ARCH -cne 'X64' -or -not [Environment]::Is64BitProcess) { throw 'Owner-run disposable Windows x64 only.' }
$policy = @(Get-NetFirewallProfile -PolicyStore ActiveStore | Sort-Object Name)
if ($policy.Count -ne 3 -or @($policy | Where-Object Enabled -ne 'True').Count -ne 0) {
  throw 'All original firewall profiles must stay enabled.'
}
$slot = Join-Path $env:RUNNER_TEMP ('chvm reserved canary ' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $slot
try {
  $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
  $msvc = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
  if (!$msvc) { throw 'Expected stock compiler.' }
  $env:CHVM_WFP_VCVARS = Join-Path $msvc 'VC\Auxiliary\Build\vcvars64.bat'
  $env:CHVM_WFP_SLOT = $slot
  & cmd.exe /d /c scripts\research\windows-m70-local-egress\compile.cmd
  if ($LASTEXITCODE -ne 0) { throw 'Compile the owned preflight first.' }
  & (Join-Path $slot 'wfp-local-canary.exe')
  if ($LASTEXITCODE -ne 0) { throw 'No contained launch permitted: preflight did not attest the exact connect-authorization deny.' }
} finally {
  Remove-Item -LiteralPath $slot -Recurse -Force
}
$after = @(Get-NetFirewallProfile -PolicyStore ActiveStore | Sort-Object Name)
if (Compare-Object @($policy | ForEach-Object { "$($_.Name)|$($_.Enabled)|$($_.DefaultInboundAction)|$($_.DefaultOutboundAction)" }) @($after | ForEach-Object { "$($_.Name)|$($_.Enabled)|$($_.DefaultInboundAction)|$($_.DefaultOutboundAction)" })) {
  throw 'Original firewall profile state changed; refuse qualification.'
}
Write-Output 'Stock firewall retained; no live endpoint or browser started.'
