param(
  [ValidateSet('Run', 'DuringLock', 'Final')]
  [string] $Phase = 'Run',
  [string] $Root
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$userSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$systemSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$allow = [Security.AccessControl.AccessControlType]::Allow
$full = [Security.AccessControl.FileSystemRights]::FullControl
$inherit = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit

function New-FixtureRoot([string] $Path, [bool] $Inheritable) {
  if (Test-Path -LiteralPath $Path) { throw 'Root must be new.' }
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetOwner($userSid)
  $acl.SetAccessRuleProtection($true, $false)
  $flags = if ($Inheritable) { $inherit } else { [Security.AccessControl.InheritanceFlags]::None }
  foreach ($id in @($userSid, $systemSid)) {
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($id, $full, $flags, [Security.AccessControl.PropagationFlags]::None, $allow)
    $acl.AddAccessRule($rule)
  }
  # Pass the security descriptor to directory creation; never create an
  # ordinary directory and then change its ACL.
  [IO.FileSystemAclExtensions]::Create([IO.DirectoryInfo]::new($Path), $acl)
}

function Test-ExactPolicy([string] $Path, [bool] $IsRoot) {
  $item = Get-Item -LiteralPath $Path -Force
  if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }
  $acl = Get-Acl -LiteralPath $Path
  $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier])
  if ($null -eq $owner -or $owner.Value -ne $userSid.Value) { return $false }
  if ($acl.AreAccessRulesProtected -ne $IsRoot) { return $false }
  $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
  if ($rules.Count -ne 2) { return $false }
  $seen = [Collections.Generic.HashSet[string]]::new()
  foreach ($rule in $rules) {
    if ($rule.AccessControlType -ne $allow -or $rule.FileSystemRights -ne $full -or $rule.IsInherited -eq $IsRoot) { return $false }
    if ($rule.IdentityReference.Value -notin @($userSid.Value, $systemSid.Value)) { return $false }
    if (-not $seen.Add($rule.IdentityReference.Value)) { return $false }
    if ($item.PSIsContainer -and $rule.InheritanceFlags -ne $inherit) { return $false }
  }
  return $true
}

function Assert-PrivatePaths([string] $Directory, [string[]] $Paths) {
  if (-not (Test-ExactPolicy $Directory $true)) { throw 'Preview fixture root did not have the exact protected owner/System ACL.' }
  $mismatches = 0
  $admins = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
  foreach ($name in $Paths) {
    $path = Join-Path $Directory $name
    if (-not (Test-ExactPolicy $path $false)) {
      $mismatches += 1
      # Only record fixture kinds and boolean/category results, never paths,
      # raw security descriptors or real SIDs.
      $acl = Get-Acl -LiteralPath $path
      $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier])
      $role = if ($null -eq $owner) { 'missing' } elseif ($owner.Value -eq $userSid.Value) { 'current-user' } elseif ($owner.Value -eq $admins.Value) { 'administrators' } elseif ($owner.Value -eq $systemSid.Value) { 'system' } else { 'other' }
      $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
      $summary = foreach ($rule in $rules) {
        $ruleRole = if ($rule.IdentityReference.Value -eq $userSid.Value) { 'user' } elseif ($rule.IdentityReference.Value -eq $systemSid.Value) { 'system' } elseif ($rule.IdentityReference.Value -eq $admins.Value) { 'administrators' } else { 'other' }
        "$ruleRole/$($rule.IsInherited)/$($rule.FileSystemRights -eq $full)/$($rule.InheritanceFlags)/$($rule.AccessControlType)"
      }
      [Console]::Error.WriteLine(("ACL mismatch: kind={0} owner={1} protected={2} count={3} roles/inherited/full/flags/type={4}" -f $name,$role,$acl.AreAccessRulesProtected,$rules.Count,($summary -join ';')))
    }
  }
  if ($mismatches -ne 0) { throw 'Real storage did not meet the exact inherited owner/System policy.' }
}

if ($Phase -eq 'DuringLock') {
  Assert-PrivatePaths $Root @(
    'installs', 'profiles', 'logs', 'tmp',
    'chvm.lock', 'chvm.lock.lock',
    'installed.json', 'tmp\stage-canary', 'tmp\stage-canary\marker.txt',
    'installs\42.0.0.0', 'installs\42.0.0.0\marker.txt'
  )
  Write-Output 'During-lock exact private inheritance passed.'
  exit 0
}
if ($Phase -eq 'Final') {
  Assert-PrivatePaths $Root @('chvm.lock','installed.json','installs\42.0.0.0','installs\42.0.0.0\marker.txt')
  if (Test-Path -LiteralPath (Join-Path $Root 'chvm.lock.lock')) { throw 'Production lock did not release.' }
  Write-Output 'Post-lock private inheritance and friendly reuse passed.'
  exit 0
}

if (-not [Environment]::Is64BitProcess -or -not $IsWindows) { throw 'Windows x64 runner required.' }
$slot = Join-Path $env:RUNNER_TEMP ('chvm-preview-storage-acl-' + [Guid]::NewGuid().ToString('N'))
$drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($slot))
if ($drive.DriveType -ne 'Fixed' -or $drive.DriveFormat -ne 'NTFS') { throw 'Stock fixed NTFS workspace required.' }
[IO.Directory]::CreateDirectory($slot) | Out-Null
try {
  $preview = Join-Path $slot 'preview'
  $control = Join-Path $slot 'no-inheritance-control'
  New-FixtureRoot $preview $true
  New-FixtureRoot $control $false
  $controlFile = Join-Path $control 'marker.txt'
  [IO.File]::WriteAllText($controlFile, 'inert control')
  if (Test-ExactPolicy $controlFile $false) {
    throw 'Control unexpectedly matched inherited preview rules; gate is inconclusive.'
  }
  $driver = Join-Path $PSScriptRoot 'storage-probe.mts'
  & node --import tsx $driver $preview $PSCommandPath
  if ($LASTEXITCODE -ne 0) { throw 'Real storage-path fixture failed.' }
  if ([IO.File]::ReadAllText($controlFile) -ne 'inert control') { throw 'Control changed.' }
  Write-Output 'Noninheriting control correctly rejected; untouched after preview operations.'
} finally {
  if (Test-Path -LiteralPath $slot) { Remove-Item -LiteralPath $slot -Recurse -Force }
}
