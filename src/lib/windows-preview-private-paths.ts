import { execFile } from 'node:child_process';
import { win32 } from 'node:path';

class PrivateWindowsPathError extends Error {}
const refused = (stage = 'probe unavailable') => new PrivateWindowsPathError(
  'Windows Chromium 70 preview needs a direct, private local chvm home and profile. ' +
  'Use a chvm home in your Windows user profile. (' + stage + ')');
const windows = String.raw`C:\Windows`;
const system = win32.join(windows, 'System32');
const psDirectory = win32.join(system, 'WindowsPowerShell', 'v1.0');

// Read-only filesystem admission. The stock host check must have verified
// native x64 Windows at C:\Windows. Accept no unknown trustee with mutation
// rights on ancestor directories or any access to the actual private paths.
// This is not a guarantee against concurrent actors with the same or elevated SID.
const probe = [
  "$ErrorActionPreference = 'Stop'",
  "$ProgressPreference = 'SilentlyContinue'",
  "$phase = 'setup'",
  'function Write-Phase([string]$name) {',
  '  $script:phase = $name',
  '  [Console]::WriteLine("chvm-private-paths=phase:" + $name)',
  '  [Console]::Out.Flush()',
  '}',
  'trap {',
  '  $known = @("Indirect directory","Unverifiable ACL","Foreign owner","Unexpected ACE","Nonprivate grant","Mutable ancestor","No direct owner full-access ACE","Invalid scope","Not local drive path","Not local NTFS","Depth limit")',
  '  $reason = if ($_.Exception.Message -cin $known) { $_.Exception.Message } else { "unknown failure" }',
  '  [Console]::WriteLine("chvm-private-paths=refused:" + $phase + ":" + $reason)',
  '  exit 0',
  '}',
  'Write-Phase "identity"',
  "$self = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
  "$system = 'S-1-5-18'",
  "$administrators = 'S-1-5-32-544'",
  // Stock SC's showsid is read-only and local; no domain account translation.
  // https://learn.microsoft.com/windows/win32/services/configuring-a-service-using-sc
  'Write-Phase "service SID"',
  "  $installer = 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'",
  "  $line = & (Join-Path $env:SystemRoot 'System32\\sc.exe') showsid TrustedInstaller",
  "  if ($LASTEXITCODE -ne 0 -or (($line -join ' ') -split '\\s+') -cnotcontains $installer) { throw 'Invalid scope' }",
  'Write-Phase "scope"',
  "$owners = @($self,$system,$administrators,$installer)",
  "$private = @($self,$system,$administrators)",
  "$allow = [Security.AccessControl.AceQualifier]::AccessAllowed",
  "$deny = [Security.AccessControl.AceQualifier]::AccessDenied",
  "function Test-Entry([string]$path,[bool]$isPrivate,[bool]$isDirectory) {",
  "  $attributes = [IO.File]::GetAttributes($path)",
  "  $directory = ($attributes -band [IO.FileAttributes]::Directory) -ne 0",
  "  if ($directory -ne $isDirectory -or ($attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Indirect directory' }",
  "  $acl = if ($directory) { [IO.Directory]::GetAccessControl($path) } else { [IO.File]::GetAccessControl($path) }",
  "  $sd = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(),0)",
  "  if (!$acl.AreAccessRulesCanonical -or $null -eq $sd.DiscretionaryAcl -or $sd.DiscretionaryAcl.Count -gt 96) { throw 'Unverifiable ACL' }",
  "  if ($sd.Owner.Value -notin $owners -or ($isPrivate -and $sd.Owner.Value -notin $private)) { throw 'Foreign owner' }",
  "  $selfAllowed = $false",
  "  foreach ($ace in $sd.DiscretionaryAcl) {",
  "    if ($ace -isnot [Security.AccessControl.CommonAce] -or $ace.IsCallback -or $ace.AceQualifier -notin @($allow,$deny)) { throw 'Unexpected ACE' }",
  "    if ($ace.AceFlags -band [Security.AccessControl.AceFlags]::InheritOnly) { continue }",
  "    if ($ace.AceQualifier -ne $allow) { continue }",
  "    $who = $ace.SecurityIdentifier.Value",
  "    if ($who -eq $self -and (($ace.AccessMask -band 0x001f01ff) -eq 0x001f01ff)) { $selfAllowed = $true }",
  "    if ($isPrivate -and $who -notin $private) { throw 'Nonprivate grant' }",
  "    # Deny replacement, redirected attributes and privilege changes by other principals.",
  "    # Create/write data to unrelated children of an ancestor is not a replacement grant.",
  "    if (!$isPrivate -and $who -notin $owners -and ($ace.AccessMask -band 0x520d0150)) { throw 'Mutable ancestor' }",
  "  }",
  "  if ($isPrivate -and !$selfAllowed) { throw 'No direct owner full-access ACE' }",
  "}",
  '$scope = ConvertFrom-Json $env:CHVM_PREVIEW_PRIVATE_PATHS',
  '$paths = $scope.paths',
  '$checked = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)',
  "if ($paths.Count -lt 1 -or $paths.Count -gt 4) { throw 'Invalid scope' }",
  "foreach ($path in $paths) {",
  "  if ($path -cnotmatch '^[A-Za-z]:\\\\' -or $path.Length -gt 32000) { throw 'Not local drive path' }",
  "  $root = [IO.Path]::GetPathRoot($path)",
  "  $drive = [IO.DriveInfo]::new($root)",
  "  if ($drive.DriveType -ne [IO.DriveType]::Fixed -or $drive.DriveFormat -ne 'NTFS') { throw 'Not local NTFS' }",
  "  $stack = [Collections.Generic.Stack[string]]::new()",
  "  $parent = [IO.Directory]::GetParent($path)",
  "  while ($null -ne $parent) {",
  "    if ($stack.Count -gt 32) { throw 'Depth limit' }",
  "    $stack.Push($parent.FullName)",
  "    $parent = $parent.Parent",
  "  }",
  '  $depth = 0',
  '  while ($stack.Count -gt 0) {',
  '    Write-Phase ("ancestor " + $depth)',
  '    $ancestor = $stack.Pop()',
  '    if ($checked.Add($ancestor)) { Test-Entry $ancestor $false $true }',
  '    $depth++',
  '  }',
  '  Write-Phase "private directory"',
  "  Test-Entry $path $true $true",
  '  $null = $checked.Add($path)',
  "}",
  '$script:entries = 0',
  'function Test-Runtime([string]$directory,[int]$depth) {',
  '  if ($depth -gt 8) { throw "Depth limit" }',
  '  foreach ($entry in ([IO.DirectoryInfo]::new($directory)).EnumerateFileSystemInfos()) {',
  '    $script:entries++',
  '    if ($script:entries -gt 256) { throw "Invalid scope" }',
  '    $isDirectory = ($entry.Attributes -band [IO.FileAttributes]::Directory) -ne 0',
  '    Test-Entry $entry.FullName $true $isDirectory',
  '    if ($isDirectory) { Test-Runtime $entry.FullName ($depth + 1) }',
  '  }',
  '}',
  'if ($scope.runtimeTree) {',
  '  if ($paths -cnotcontains $scope.runtimeTree) { throw "Invalid scope" }',
  '  Write-Phase "runtime companion"',
  '  Test-Runtime $scope.runtimeTree 0',
  '}',
  "[Console]::WriteLine('chvm-private-paths=verified')",
].join('\n');

const phasePattern = /^chvm-private-paths=phase:(identity|service SID|scope|ancestor \d{1,2}|private directory|runtime companion)$/;

export async function assertWindowsPreviewPrivatePaths(paths: readonly string[], runtimeTree?: string): Promise<void> {
  try {
    const stdout = await new Promise<string>((accept, reject) => {
      const child = execFile(win32.join(psDirectory, 'powershell.exe'), [
        // PowerShell 5.1 consumes -Command after Windows/native argv quoting.
        // Its documented encoding keeps the fixed script intact; paths are
        // passed separately as bounded data, never interpolated into the command.
        '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(probe, 'utf16le').toString('base64'),
      ], {
        shell: false, encoding: 'utf8', timeout: runtimeTree ? 25_000 : 12_000, maxBuffer: 4_096, windowsHide: true,
        cwd: system,
        env: {
          SystemRoot: windows, WINDIR: windows, PATH: system,
          PSModulePath: win32.join(psDirectory, 'Modules'),
          CHVM_PREVIEW_PRIVATE_PATHS: JSON.stringify({ paths, runtimeTree }),
        },
      }, (error, output, stderr) => {
        if (!error && !stderr) return accept(output);
        const recentPhase = output.trimEnd().split(/\r?\n/).at(-1)?.match(phasePattern)?.[1];
        const stage = error?.killed ? 'probe timed out' + (recentPhase ? ' at ' + recentPhase : '') :
          /ParserError|UnexpectedToken/.test(stderr) ? 'probe parser failure' : 'probe process failed';
        reject(refused(stage));
      });
      child.stdin?.end();
    });
    const replies = stdout.trimEnd().split(/\r?\n/);
    const reply = replies.pop() ?? '';
    if (reply === 'chvm-private-paths=verified' && replies.length > 0 && replies.every(line => phasePattern.test(line))) return;
    const reason = /^chvm-private-paths=refused:((?:ancestor \d{1,2}|private directory|runtime companion|setup|identity|service SID|scope):(?:Indirect directory|Unverifiable ACL|Foreign owner|Unexpected ACE|Nonprivate grant|Mutable ancestor|No direct owner full-access ACE|Invalid scope|Not local drive path|Not local NTFS|Depth limit|unknown failure))$/.exec(reply);
    throw refused(reason?.[1]);
  } catch (error) {
    if (error instanceof PrivateWindowsPathError) throw error;
    throw refused();
  }
}
