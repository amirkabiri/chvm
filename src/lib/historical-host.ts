import childProcess from 'node:child_process';
import { win32 } from 'node:path';

const hostError =
  'Historical testing requires a verified native Windows x64 host.';
const marker = 'chvm-processor-architecture=';
const windowsRoot = String.raw`C:\Windows`;
const systemDirectory = win32.join(windowsRoot, 'System32');
const powerShellDirectory = win32.join(
  systemDirectory,
  'WindowsPowerShell',
  'v1.0'
);
const powershell = win32.join(powerShellDirectory, 'powershell.exe');

// os.machine() is not sufficient on Windows ARM under emulation. Read the
// platform architecture from the local Win32_Processor provider instead.
// https://learn.microsoft.com/windows/arm/apps-on-arm-x86-emulation#detecting-emulation
// https://learn.microsoft.com/windows/win32/cimwin32prov/win32-processor#properties
// Architecture 9 is x64, 12 is ARM64. Report every processor, not just one.
// Use the stock .NET Framework WMI client directly. The CIM PowerShell
// module import stalled on a stock runner before it could query anything.
// https://learn.microsoft.com/dotnet/api/system.management.managementobjectsearcher.-ctor
const processorProbe = [
  "$ErrorActionPreference = 'Stop'",
  "[void][Reflection.Assembly]::Load('System.Management, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a')",
  String.raw`$scope = [System.Management.ManagementScope]::new('root\CIMV2')`,
  "$query = [System.Management.ObjectQuery]::new('SELECT Architecture FROM Win32_Processor')",
  '$options = [System.Management.EnumerationOptions]::new()',
  '$options.Timeout = [TimeSpan]::FromSeconds(5)',
  '$searcher = [System.Management.ManagementObjectSearcher]::new($scope, $query, $options)',
  'try {',
  '  $processors = $searcher.Get()',
  '  try {',
  '    foreach ($processor in $processors) {',
  "      if ($null -eq $processor['Architecture']) { throw 'Missing processor architecture' }",
  "      [Console]::WriteLine('chvm-processor-architecture=' + [int] $processor['Architecture'])",
  '    }',
  '  } finally { $processors.Dispose() }',
  '} finally { $searcher.Dispose() }',
].join('\n');

export async function assertHistoricalNativeHost(): Promise<void> {
  if (
    process.platform !== 'win32' ||
    process.arch !== 'x64' ||
    process.env.PROCESSOR_ARCHITEW6432?.trim().toUpperCase() === 'ARM64'
  ) {
    throw new Error(hostError);
  }

  // This pilot is scoped to the stock C:\Windows layout. Use a fixed path
  // and fixed child environment, not PATH or an inherited SystemRoot path.
  if (
    !process.env.SystemRoot ||
    !/^c:[\\/]windows[\\/]?$/i.test(process.env.SystemRoot)
  ) {
    throw new Error(hostError);
  }

  let stdout: string;
  try {
    stdout = await new Promise<string>((resolve, reject) => {
      const child = childProcess.execFile(
        powershell,
        [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          processorProbe,
        ],
        {
          encoding: 'utf8',
          timeout: 8000,
          maxBuffer: 4096,
          windowsHide: true,
          shell: false,
          cwd: systemDirectory,
          env: {
            SystemRoot: windowsRoot,
            WINDIR: windowsRoot,
            PATH: systemDirectory,
            PSModulePath: win32.join(powerShellDirectory, 'Modules'),
          },
        },
        (error, output, stderr) => {
          if (error || stderr) reject(new Error(hostError));
          else resolve(output);
        }
      );
      child.stdin?.end();
    });
  } catch {
    throw new Error(hostError);
  }

  const lines = stdout.replace(/\r?\n$/, '').split(/\r?\n/);
  if (!lines.every(line => line === marker + '9')) throw new Error(hostError);
}
