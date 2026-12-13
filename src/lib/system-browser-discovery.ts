import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { release } from 'node:os';
import { posix, win32 } from 'node:path';
import { promisify } from 'node:util';

export type SystemBrowserProvider = 'edge-system' | 'safari-system' | 'safari-tp' | 'firefox-system';
type BinaryArch = 'arm64' | 'x64';
type Reason = 'path-unreadable' | 'metadata-unavailable' | 'identity-unverified' |
  'architecture-unverified' | 'signature-unverified' | 'metadata-command-failed' |
  'version-read-failed' | 'signature-command-failed' | 'publisher-unverified' | 'metadata-timeout' |
  'signature-module-unavailable' | 'signature-path-unavailable';

export type SystemBrowserObservation =
  | { provider: SystemBrowserProvider; state: 'not-found' }
  | { provider: SystemBrowserProvider; state: 'unverified'; reasons: Reason[] }
  | {
      provider: SystemBrowserProvider;
      state: 'found';
      version: string;
      build: string;
      path: string;
      artifactArchitectures: BinaryArch[];
    };

export interface DiscoveryHost {
  platform: string;
  arch: string;
  osRelease: string;
  env: NodeJS.ProcessEnv;
}

export interface BrowserDiscoveryIO {
  realpath(path: string): Promise<string>;
  read(path: string, position: number, count: number, direct?: boolean): Promise<Buffer>;
  run(executable: string, argv: string[], env?: NodeJS.ProcessEnv, input?: Buffer): Promise<string>;
}

const run = promisify(execFile);
const fsIO: BrowserDiscoveryIO = {
  realpath,
  async read(path, position, count, direct) {
    const file = await open(path, direct ?
      constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW : 'r');
    try {
      if (!(await file.stat()).isFile()) throw new Error('Not a file');
      const buffer = Buffer.alloc(count);
      const { bytesRead } = await file.read(buffer, 0, count, position);
      return buffer.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
  },
  async run(executable, argv, env, input) {
    const pending = run(executable, argv, {
      env,
      cwd: process.platform === 'win32' ? windowsSystem32 : '/',
      encoding: 'utf8',
      maxBuffer: 512 * 1024,
      timeout: 20_000,
      windowsHide: true,
    });
    if (input !== undefined) {
      const stdin = pending.child.stdin;
      // The child exit status carries the error when plutil closes early.
      stdin?.on('error', () => {});
      stdin?.end(input);
    }
    return (await pending).stdout;
  },
};

// Proof scope: a standard C:\\Windows installation. Never choose an executable
// or PowerShell module search path from inherited environment variables.
const windowsRoot = 'C:\\Windows';
const windowsSystem32 = win32.join(windowsRoot, 'System32');
const windowsPowerShell = win32.join(windowsSystem32, 'WindowsPowerShell', 'v1.0');
const powershellExe = win32.join(windowsPowerShell, 'powershell.exe');
const fixedShellKeys = new Set([
  'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC', 'PATH', 'PSMODULEPATH',
  'CHVM_SYSTEM_PROBE_TARGET', 'DEVPATH', '__COMPAT_LAYER',
]);

function powershellEnvironment(host: DiscoveryHost, path: string): NodeJS.ProcessEnv {
  // Preserve normal Windows sign-in/trust context. In particular, do not
  // change the user's PowerShell execution policy. Keep user-controlled
  // executable/module search and CLR loader/profiler hooks out of the child.
  const runtimeContext = Object.fromEntries(Object.entries(host.env).filter(([key, value]) => {
    const upper = key.toUpperCase();
    return typeof value === 'string' && !fixedShellKeys.has(upper) &&
      !/^(COR_|CORECLR_|COMPLUS_|DOTNET_|APPDOMAIN_MANAGER_)/.test(upper);
  }));
  return {
    ...runtimeContext,
    SystemRoot: windowsRoot,
    windir: windowsRoot,
    SystemDrive: 'C:',
    ComSpec: win32.join(windowsSystem32, 'cmd.exe'),
    PATH: windowsSystem32,
    PSModulePath: win32.join(windowsPowerShell, 'Modules'),
    CHVM_SYSTEM_PROBE_TARGET: path,
  };
}

const stableEdgeRelativePath = ['Microsoft', 'Edge', 'Application', 'msedge.exe'];
const nativeMachCpu: Record<number, BinaryArch> = {
  0x01000007: 'x64',
  0x0100000c: 'arm64',
};
// The exact observed vendor leaf subject is deliberately narrow for this proof.
const microsoftSubject = 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US';
const versionPattern = /^\d+(?:\.\d+){0,7}$/;

async function peX64(io: BrowserDiscoveryIO, path: string): Promise<boolean> {
  const dos = await io.read(path, 0, 64);
  if (dos.length !== 64 || dos.readUInt16LE(0) !== 0x5a4d) return false;
  const offset = dos.readUInt32LE(60);
  if (offset < 64 || offset > 1_048_576) return false;
  const pe = await io.read(path, offset, 26);
  return pe.length === 26 && pe.readUInt32LE(0) === 0x00004550 &&
    pe.readUInt16LE(4) === 0x8664 && pe.readUInt16LE(24) === 0x020b;
}

async function machArchitectures(io: BrowserDiscoveryIO, path: string, direct?: boolean): Promise<BinaryArch[]> {
  const header = await io.read(path, 0, 8, direct);
  if (header.length !== 8) return [];
  const magic = header.readUInt32BE(0);
  if (magic === 0xcffaedfe || magic === 0xfeedfacf) {
    const cpu = magic === 0xcffaedfe ? header.readUInt32LE(4) : header.readUInt32BE(4);
    return nativeMachCpu[cpu] ? [nativeMachCpu[cpu]] : [];
  }
  const littleEndian = magic === 0xbebafeca || magic === 0xbfbafeca;
  if (magic !== 0xcafebabe && magic !== 0xcafebabf && !littleEndian) return [];
  const uint32 = (bytes: Buffer, at: number) =>
    littleEndian ? bytes.readUInt32LE(at) : bytes.readUInt32BE(at);
  const count = uint32(header, 4);
  if (count === 0 || count > 16) return [];
  const stride = magic === 0xcafebabf || magic === 0xbfbafeca ? 32 : 20;
  const slices = await io.read(path, 8, count * stride, direct);
  if (slices.length !== count * stride) return [];
  const architectures = new Set<BinaryArch>();
  for (let index = 0; index < count; index++) {
    const arch = nativeMachCpu[uint32(slices, index * stride)];
    if (arch) architectures.add(arch);
  }
  return [...architectures].sort();
}

function parseObject(stdout: string): Record<string, unknown> {
  const data: unknown = JSON.parse(stdout.replace(/^\uFEFF/u, ''));
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error('Expected an object');
  }
  return data as Record<string, unknown>;
}

function numericVersion(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 60 && versionPattern.test(value);
}

function windowsFixedRoot(value: string | undefined): value is string {
  return typeof value === 'string' && /^[a-z]:\\/i.test(value) && !value.includes('\0');
}

type Attempt = Omit<Extract<SystemBrowserObservation, { state: 'found' }>, 'provider' | 'state'> | Reason;

function absent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

async function examine(
  io: BrowserDiscoveryIO,
  provider: SystemBrowserProvider,
  candidates: string[],
  inspect: (path: string) => Promise<Attempt>,
): Promise<SystemBrowserObservation> {
  const rejected = new Set<Reason>();
  for (const candidate of candidates) {
    let path: string;
    try {
      path = await io.realpath(candidate);
    } catch (error) {
      if (!absent(error)) rejected.add('path-unreadable');
      continue;
    }
    try {
      const result = await inspect(path);
      if (typeof result !== 'string') return { provider, state: 'found', ...result };
      rejected.add(result);
    } catch {
      rejected.add('metadata-unavailable');
    }
  }
  return rejected.size
    ? { provider, state: 'unverified', reasons: [...rejected] }
    : { provider, state: 'not-found' };
}

// The candidate path is data in the child environment, not PowerShell source.
const edgeMetadata = Buffer.from(
  `$ErrorActionPreference = 'Stop'
$target = $env:CHVM_SYSTEM_PROBE_TARGET
try {
  $info = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($target)
  $productVersion = '{0}.{1}.{2}.{3}' -f $info.ProductMajorPart, $info.ProductMinorPart, $info.ProductBuildPart, $info.ProductPrivatePart
  $fileVersion = '{0}.{1}.{2}.{3}' -f $info.FileMajorPart, $info.FileMinorPart, $info.FileBuildPart, $info.FilePrivatePart
} catch { Write-Output '{"failed":"version"}'; exit 0 }
try {
  Import-Module (Join-Path $PSHOME 'Modules\\Microsoft.PowerShell.Security\\Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
} catch { Write-Output '{"failed":"module"}'; exit 0 }
try {
  $sig = Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $target -ErrorAction Stop
  $subject = if ($null -ne $sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { '' }
} catch {
  if ($_.CategoryInfo.Category -eq [System.Management.Automation.ErrorCategory]::ObjectNotFound) {
    Write-Output '{"failed":"path"}'
  } else { Write-Output '{"failed":"signature"}' }
  exit 0
}
@{ product = $info.ProductName; version = $productVersion; build = $fileVersion; status = [string]$sig.Status; subject = $subject } | ConvertTo-Json -Compress`,
  'utf16le',
).toString('base64');

async function probeEdge(io: BrowserDiscoveryIO, host: DiscoveryHost): Promise<SystemBrowserObservation> {
  const roots = ['ProgramFiles(x86)', 'ProgramFiles', 'ProgramW6432']
    .map(key => host.env[key]).filter(windowsFixedRoot);
  const candidates = [...new Map(roots.map(root => {
    const path = win32.join(root, ...stableEdgeRelativePath);
    return [path.toLowerCase(), path] as const;
  })).values()];
  const systemRoot = host.env.SystemRoot;
  if (systemRoot?.toLowerCase() !== windowsRoot.toLowerCase() || candidates.length === 0) {
    return { provider: 'edge-system', state: 'unverified', reasons: ['path-unreadable'] };
  }
  return examine(io, 'edge-system', candidates, async path => {
    if (!windowsFixedRoot(path)) return 'path-unreadable';
    if (!await peX64(io, path)) return 'architecture-unverified';
    let stdout: string;
    try {
      stdout = await io.run(
        powershellExe,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', edgeMetadata],
        powershellEnvironment(host, path),
      );
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'killed' in error && error.killed) {
        return 'metadata-timeout';
      }
      return 'metadata-command-failed';
    }
    const info = parseObject(stdout);
    if (info.failed === 'version') return 'version-read-failed';
    if (info.failed === 'module') return 'signature-module-unavailable';
    if (info.failed === 'path') return 'signature-path-unavailable';
    if (info.failed === 'signature') return 'signature-command-failed';
    if (info.status !== 'Valid') return 'signature-unverified';
    if (info.subject !== microsoftSubject) return 'publisher-unverified';
    if (info.product !== 'Microsoft Edge') return 'identity-unverified';
    if (!numericVersion(info.version) || !numericVersion(info.build) ||
        info.version === '0.0.0.0' || info.build === '0.0.0.0') return 'metadata-unavailable';
    return { path, version: info.version, build: info.build, artifactArchitectures: ['x64'] };
  });
}

interface SafariApp {
  provider: 'safari-system' | 'safari-tp';
  id: 'com.apple.Safari' | 'com.apple.SafariTechnologyPreview';
  paths: string[];
}

const safariApps: SafariApp[] = [
  {
    provider: 'safari-system',
    id: 'com.apple.Safari',
    paths: ['/System/Applications/Safari.app', '/Applications/Safari.app',
      '/System/Cryptexes/App/System/Applications/Safari.app'],
  },
  {
    provider: 'safari-tp',
    id: 'com.apple.SafariTechnologyPreview',
    paths: ['/Applications/Safari Technology Preview.app'],
  },
];

function safelyInside(path: string, root: string): boolean {
  const relative = posix.relative(root, path);
  return relative !== '' && relative !== '..' && !relative.startsWith('../') &&
    !posix.isAbsolute(relative);
}

async function probeSafari(io: BrowserDiscoveryIO, app: SafariApp): Promise<SystemBrowserObservation> {
  return examine(io, app.provider, app.paths, async path => {
    const info = parseObject(await io.run(
      '/usr/bin/plutil',
      ['-convert', 'json', '-o', '-', posix.join(path, 'Contents', 'Info.plist')],
    ));
    if (info.CFBundleIdentifier !== app.id) return 'identity-unverified';
    const name = info.CFBundleExecutable;
    if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._ -]{0,127}$/.test(name)) {
      return 'identity-unverified';
    }
    if (!numericVersion(info.CFBundleShortVersionString) || !numericVersion(info.CFBundleVersion)) {
      return 'metadata-unavailable';
    }
    const executable = await io.realpath(posix.join(path, 'Contents', 'MacOS', name));
    if (!safelyInside(executable, path)) return 'identity-unverified';
    const architectures = await machArchitectures(io, executable);
    if (!architectures.includes('arm64')) return 'architecture-unverified';
    try {
      await io.run('/usr/bin/codesign', [
        '--verify', '--strict', '-R=anchor apple and identifier = "' + app.id + '"', path,
      ]);
    } catch {
      return 'signature-unverified';
    }
    return {
      path, version: info.CFBundleShortVersionString, build: info.CFBundleVersion,
      artifactArchitectures: architectures,
    };
  });
}


const firefoxPath = '/Applications/Firefox.app';
const firefoxBundleId = 'org.mozilla.firefox';
const firefoxExecutableName = 'firefox';
const firefoxPlistLimit = 64 * 1024;
const firefoxMetadataEnvironment = { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' };
// Mozilla's Developer ID application requirement for the ordinary Firefox
// bundle. A bundle ID is not evidence of its update channel.
const firefoxRequirement = 'anchor apple generic and identifier = "org.mozilla.firefox" and ' +
  'certificate 1[field.1.2.840.113635.100.6.2.6] and ' +
  'certificate leaf[field.1.2.840.113635.100.6.1.13] and ' +
  'certificate leaf[subject.OU] = "43AQ936H96"';

async function probeFirefox(io: BrowserDiscoveryIO): Promise<SystemBrowserObservation> {
  return examine(io, 'firefox-system', [firefoxPath], async path => {
    if (path !== firefoxPath) return 'identity-unverified';
    const plist = posix.join(path, 'Contents', 'Info.plist');
    const executable = posix.join(path, 'Contents', 'MacOS', firefoxExecutableName);
    const directBundlePaths = async () =>
      await io.realpath(path) === path &&
      await io.realpath(plist) === plist &&
      await io.realpath(executable) === executable;
    if (!await directBundlePaths()) return 'identity-unverified';

    // Pass only bounded bytes to the parser, never a path which plutil might
    // resolve on its own. This is an observation, not a launch/race guarantee.
    const bytes = await io.read(plist, 0, firefoxPlistLimit + 1, true);
    if (bytes.length === 0 || bytes.length > firefoxPlistLimit) return 'metadata-unavailable';
    const info = parseObject(await io.run(
      '/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'],
      firefoxMetadataEnvironment, bytes,
    ));
    if (info.CFBundleIdentifier !== firefoxBundleId ||
        info.CFBundleExecutable !== firefoxExecutableName) return 'identity-unverified';
    if (!numericVersion(info.CFBundleShortVersionString) ||
        !/^\d+(?:\.\d+){1,3}$/.test(info.CFBundleShortVersionString) ||
        !numericVersion(info.CFBundleVersion)) return 'metadata-unavailable';

    const architectures = await machArchitectures(io, executable, true);
    if (!architectures.includes('arm64')) return 'architecture-unverified';
    try {
      await io.run('/usr/bin/codesign', [
        '--verify', '--strict', '--all-architectures', '-R=' + firefoxRequirement, path,
      ], firefoxMetadataEnvironment);
    } catch {
      return 'signature-unverified';
    }
    if (!await directBundlePaths() ||
        !bytes.equals(await io.read(plist, 0, firefoxPlistLimit + 1, true))) {
      return 'metadata-unavailable';
    }

    return {
      path, version: info.CFBundleShortVersionString, build: info.CFBundleVersion,
      artifactArchitectures: architectures,
    };
  });
}

// Proof only: fixed first-party install paths, no browser launch, no install/update.
// A matching file architecture is not evidence of a launched or native process.
export async function discoverSystemBrowsers(
  host: DiscoveryHost = {
    platform: process.platform, arch: process.arch, osRelease: release(), env: process.env,
  },
  io: BrowserDiscoveryIO = fsIO,
  options: { includeFirefox?: boolean } = {},
) {
  const target = { platform: host.platform, arch: host.arch, osRelease: host.osRelease };
  if (host.platform === 'win32' && host.arch === 'x64') {
    return { target, observations: [await probeEdge(io, host)] };
  }
  if (host.platform === 'darwin' && host.arch === 'arm64') {
    const probes = safariApps.map(app => probeSafari(io, app));
    if (options.includeFirefox) probes.push(probeFirefox(io));
    return { target, observations: await Promise.all(probes) };
  }
  return { target, observations: [] as SystemBrowserObservation[] };
}
