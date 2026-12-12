# Research-only observation of a stock Windows Chromium fixture. Does not
# start/stop processes, request elevated access, or alter browser policy.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateRange(1, 2147483647)][int] $BrowserPid,
  [Parameter(Mandatory)][string] $BrowserPath,
  [Parameter(Mandatory)][string] $ProfilePath,
  [ValidateSet('headless','graphical')][string] $Mode = 'headless'
)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT' -or -not [Environment]::Is64BitProcess -or -not $env:RUNNER_TEMP) {
  throw 'This probe requires a 64-bit PowerShell process on the disposable Windows CI runner.'
}

# Microsoft Win32: OpenProcessToken, GetTokenInformation,
# TOKEN_INFORMATION_CLASS (TokenRestrictedSids and TokenIntegrityLevel),
# QueryFullProcessImageNameW, GetProcessTimes and CommandLineToArgvW.
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class ChvmRendererObservation {
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder path, ref int length);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool GetProcessTimes(IntPtr process, out long started, out long exited, out long kernel, out long user);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("advapi32.dll", SetLastError = true)]
  private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll", SetLastError = true)]
  private static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr data, int length, out int required);
  [DllImport("advapi32.dll")]
  private static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
  [DllImport("advapi32.dll")]
  private static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  private static extern IntPtr CommandLineToArgvW(string line, out int count);
  [DllImport("kernel32.dll")]
  private static extern IntPtr LocalFree(IntPtr allocation);

  public sealed class Sample {
    public string Image;
    public long Started;
    public int IntegrityRid;
    public int RestrictedSidCount;
  }

  private static Exception Win32Error() {
    return new Win32Exception(Marshal.GetLastWin32Error());
  }
  private static int ReadToken(IntPtr token, int kind, Func<IntPtr,int> read) {
    int size;
    if (GetTokenInformation(token, kind, IntPtr.Zero, 0, out size) ||
        Marshal.GetLastWin32Error() != 122 || size < 4 || size > 1024 * 1024)
      throw new InvalidOperationException("Invalid token information size.");
    IntPtr data = Marshal.AllocHGlobal(size);
    try {
      int actual;
      if (!GetTokenInformation(token, kind, data, size, out actual)) throw Win32Error();
      if (actual < 4 || actual > size) throw new InvalidOperationException("Invalid token information length.");
      return read(data);
    } finally { Marshal.FreeHGlobal(data); }
  }

  public static Sample Read(int pid) {
    const uint QueryLimitedInformation = 0x1000, TokenQuery = 0x0008, StillActive = 259;
    const int TokenRestrictedSids = 11, TokenIntegrityLevel = 25;
    IntPtr process = OpenProcess(QueryLimitedInformation, false, pid);
    if (process == IntPtr.Zero) throw Win32Error();
    try {
      int length = 32768;
      var path = new StringBuilder(length);
      long started, exited, kernel, user;
      uint code;
      if (!QueryFullProcessImageName(process, 0, path, ref length)) throw Win32Error();
      if (!GetProcessTimes(process, out started, out exited, out kernel, out user)) throw Win32Error();
      IntPtr token;
      if (!OpenProcessToken(process, TokenQuery, out token)) throw Win32Error();
      try {
        int integrity = ReadToken(token, TokenIntegrityLevel, delegate(IntPtr p) {
          IntPtr sid = Marshal.ReadIntPtr(p);  // TOKEN_MANDATORY_LABEL.Label.Sid
          if (sid == IntPtr.Zero) throw new InvalidOperationException("Missing integrity SID.");
          IntPtr count = GetSidSubAuthorityCount(sid);
          if (count == IntPtr.Zero || Marshal.ReadByte(count) == 0)
            throw new InvalidOperationException("Missing integrity RID.");
          IntPtr rid = GetSidSubAuthority(sid, (uint)(Marshal.ReadByte(count) - 1));
          if (rid == IntPtr.Zero) throw new InvalidOperationException("Missing integrity RID.");
          return Marshal.ReadInt32(rid);
        });
        int restricted = ReadToken(token, TokenRestrictedSids, p => Marshal.ReadInt32(p)); // TOKEN_GROUPS.GroupCount
        if (!GetExitCodeProcess(process, out code)) throw Win32Error();
        if (code != StillActive || integrity < 0 || restricted < 0)
          throw new InvalidOperationException("No live, valid token observation.");
        return new Sample { Image = path.ToString(), Started = started,
          IntegrityRid = integrity, RestrictedSidCount = restricted };
      } finally { CloseHandle(token); }
    } finally { CloseHandle(process); }
  }

  public static string[] SplitArgs(string line) {
    int count;
    IntPtr argv = CommandLineToArgvW(line, out count);
    if (argv == IntPtr.Zero) throw Win32Error();
    try {
      var result = new string[count];
      for (int i = 0; i < count; i++)
        result[i] = Marshal.PtrToStringUni(Marshal.ReadIntPtr(argv, i * IntPtr.Size));
      return result;
    } finally { LocalFree(argv); }
  }
}
'@

function Is-Same([string] $A, [string] $B) {
  [string]::Equals($A, $B, [StringComparison]::OrdinalIgnoreCase)
}
$temp = [IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\') + '\'
function Get-FixturePath([string] $Path) {
  if ($Path -notmatch '^[A-Za-z]:[\\/]') { throw 'Expected an absolute fixture path.' }
  $full = [IO.Path]::GetFullPath($Path)
  if (-not $full.StartsWith($temp, [StringComparison]::OrdinalIgnoreCase) -or
      -not (Test-Path -LiteralPath $full)) {
    throw 'Expected an existing fixture path within RUNNER_TEMP.'
  }
  $full
}
$image = Get-FixturePath $BrowserPath
$profile = Get-FixturePath $ProfilePath
if (-not (Is-Same ([IO.Path]::GetFileName($image)) 'chrome.exe')) { throw 'Expected managed chrome.exe.' }

function Test-Creation($Row, $Sample) {
  # CIM timestamps can have less precision than Win32 FILETIME.
  $delta = [long]($Row.CreationDate.ToUniversalTime().ToFileTimeUtc() - $Sample.Started)
  [Math]::Abs($delta) -le [TimeSpan]::TicksPerMillisecond
}
function Get-CimProcess([string] $Filter) {
  Get-CimInstance -ClassName Win32_Process -Property ProcessId, ParentProcessId, CommandLine, CreationDate `
    -Filter $Filter -OperationTimeoutSec 5
}
$brokerRow = Get-CimProcess "ProcessId = $BrowserPid"
if (-not $brokerRow -or -not $brokerRow.CommandLine -or -not $brokerRow.CreationDate) {
  throw 'Fixture broker is not observable.'
}
$brokerArgs = [ChvmRendererObservation]::SplitArgs($brokerRow.CommandLine)
$matchingMode = [bool](@($brokerArgs | Where-Object { $_ -cmatch '^--headless(?:=chrome|=new)? | Where-Object { $_.StartsWith('--user-data-dir=', [StringComparison]::Ordinal) })
if ($profiles.Count -ne 1 -or -not (Is-Same $profiles[0] ('--user-data-dir=' + $profile)) -or
    $matchingMode -ne ($Mode -eq 'headless') -or
    @($brokerArgs | Where-Object { $_ -cmatch '^--type=' }).Count) {
  throw 'Observation target is not the expected fixture broker and requested display mode.'
}
$broker = [ChvmRendererObservation]::Read($BrowserPid)
if (-not (Is-Same $broker.Image $image) -or -not (Test-Creation $brokerRow $broker)) {
  throw 'Fixture broker identity did not match.'
}

$timer = [Diagnostics.Stopwatch]::StartNew()
do {
  foreach ($row in @(Get-CimProcess "ParentProcessId = $BrowserPid")) {
    if (-not $row.CommandLine -or -not $row.CreationDate) { continue }
    $argsForChild = [ChvmRendererObservation]::SplitArgs($row.CommandLine)
    if ($argsForChild -cnotcontains '--type=renderer') { continue }
    try { $renderer = [ChvmRendererObservation]::Read([int]$row.ProcessId) }
    catch { continue } # Transient exits or ACL denial cannot count as observation.
    if (-not (Is-Same $renderer.Image $image) -or -not (Test-Creation $row $renderer) -or
        $renderer.Started -lt $broker.Started -or $renderer.IntegrityRid -gt 0x1000 -or
        $renderer.IntegrityRid -ge $broker.IntegrityRid -or
        $renderer.RestrictedSidCount -le $broker.RestrictedSidCount) { continue }
    $again = [ChvmRendererObservation]::Read($BrowserPid)
    if ($again.Started -ne $broker.Started -or -not (Is-Same $again.Image $image) -or
        $again.IntegrityRid -ne $broker.IntegrityRid -or
        $again.RestrictedSidCount -ne $broker.RestrictedSidCount) {
      throw 'Fixture broker changed during observation.'
    }
    [ordered]@{
      schemaVersion = 1
      status = 'observed-restricted-renderer'
      browserPid = $BrowserPid
      rendererPid = [int]$row.ProcessId
      browserIntegrityRid = $broker.IntegrityRid
      rendererIntegrityRid = $renderer.IntegrityRid
      browserRestrictedSidCount = $broker.RestrictedSidCount
      rendererRestrictedSidCount = $renderer.RestrictedSidCount
    } | ConvertTo-Json -Compress
    exit 0
  }
  Start-Sleep -Milliseconds 200
} while ($timer.Elapsed.TotalSeconds -lt 8)
throw 'No attributable live renderer with lower integrity and more restricting SIDs was observed.'
 }).Count)
$profiles = @($brokerArgs | Where-Object { $_.StartsWith('--user-data-dir=', [StringComparison]::Ordinal) })
if ($profiles.Count -ne 1 -or -not (Is-Same $profiles[0] ('--user-data-dir=' + $profile)) -or
    -not (@($brokerArgs | Where-Object { $_ -cmatch '^--headless(?:=chrome|=new)?$' }).Count) -or
    @($brokerArgs | Where-Object { $_ -cmatch '^--type=' }).Count) {
  throw 'Observation target is not the expected headless fixture broker.'
}
$broker = [ChvmRendererObservation]::Read($BrowserPid)
if (-not (Is-Same $broker.Image $image) -or -not (Test-Creation $brokerRow $broker)) {
  throw 'Fixture broker identity did not match.'
}

$timer = [Diagnostics.Stopwatch]::StartNew()
do {
  foreach ($row in @(Get-CimProcess "ParentProcessId = $BrowserPid")) {
    if (-not $row.CommandLine -or -not $row.CreationDate) { continue }
    $argsForChild = [ChvmRendererObservation]::SplitArgs($row.CommandLine)
    if ($argsForChild -cnotcontains '--type=renderer') { continue }
    try { $renderer = [ChvmRendererObservation]::Read([int]$row.ProcessId) }
    catch { continue } # Transient exits or ACL denial cannot count as observation.
    if (-not (Is-Same $renderer.Image $image) -or -not (Test-Creation $row $renderer) -or
        $renderer.Started -lt $broker.Started -or $renderer.IntegrityRid -gt 0x1000 -or
        $renderer.IntegrityRid -ge $broker.IntegrityRid -or
        $renderer.RestrictedSidCount -le $broker.RestrictedSidCount) { continue }
    $again = [ChvmRendererObservation]::Read($BrowserPid)
    if ($again.Started -ne $broker.Started -or -not (Is-Same $again.Image $image) -or
        $again.IntegrityRid -ne $broker.IntegrityRid -or
        $again.RestrictedSidCount -ne $broker.RestrictedSidCount) {
      throw 'Fixture broker changed during observation.'
    }
    [ordered]@{
      schemaVersion = 1
      status = 'observed-restricted-renderer'
      browserPid = $BrowserPid
      rendererPid = [int]$row.ProcessId
      browserIntegrityRid = $broker.IntegrityRid
      rendererIntegrityRid = $renderer.IntegrityRid
      browserRestrictedSidCount = $broker.RestrictedSidCount
      rendererRestrictedSidCount = $renderer.RestrictedSidCount
    } | ConvertTo-Json -Compress
    exit 0
  }
  Start-Sleep -Milliseconds 200
} while ($timer.Elapsed.TotalSeconds -lt 8)
throw 'No attributable live renderer with lower integrity and more restricting SIDs was observed.'
