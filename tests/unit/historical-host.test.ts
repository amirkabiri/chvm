import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import childProcess from 'node:child_process';
import { assertHistoricalNativeHost } from '../../src/lib/historical-host.js';

const hostError =
  'Historical testing requires a verified native Windows x64 host.';
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const originalArch = Object.getOwnPropertyDescriptor(process, 'arch')!;

function mockProcess(platform: NodeJS.Platform, arch: NodeJS.Architecture) {
  Object.defineProperty(process, 'platform', {
    ...originalPlatform,
    value: platform,
  });
  Object.defineProperty(process, 'arch', { ...originalArch, value: arch });
}

function probeResult(stdout: string, stderr = '', error: Error | null = null) {
  type Callback = (error: Error | null, stdout: string, stderr: string) => void;
  const response = (
    _file: string,
    _args: readonly string[],
    _options: unknown,
    callback: Callback
  ) => {
    callback(error, stdout, stderr);
    return new childProcess.ChildProcess();
  };
  return jest
    .spyOn(childProcess, 'execFile')
    .mockImplementation(response as typeof childProcess.execFile);
}

describe('historical pilot native Windows host check', () => {
  beforeEach(() => {
    mockProcess('win32', 'x64');
    const env = { ...process.env, SystemRoot: 'C:\\Windows' };
    delete (env as NodeJS.ProcessEnv).PROCESSOR_ARCHITEW6432;
    jest.replaceProperty(process, 'env', env);
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', originalPlatform);
    Object.defineProperty(process, 'arch', originalArch);
    jest.restoreAllMocks();
  });

  it.each([
    { platform: 'linux', arch: 'x64' },
    { platform: 'darwin', arch: 'arm64' },
    { platform: 'win32', arch: 'ia32' },
    { platform: 'win32', arch: 'arm64' },
  ] as const)(
    'does not start a probe on $platform/$arch',
    async ({ platform, arch }) => {
      mockProcess(platform, arch);
      const probe = probeResult('chvm-processor-architecture=9\r\n');
      await expect(assertHistoricalNativeHost()).rejects.toThrow(hostError);
      expect(probe).not.toHaveBeenCalled();
    }
  );

  it('does not start a probe when Windows reports an ARM64 emulation host', async () => {
    process.env.PROCESSOR_ARCHITEW6432 = 'ARM64';
    const probe = probeResult('chvm-processor-architecture=9\r\n');
    await expect(assertHistoricalNativeHost()).rejects.toThrow(hostError);
    expect(probe).not.toHaveBeenCalled();
  });

  it.each([
    '',
    'Windows',
    'C:Windows',
    '\\\\server\\share',
    'C:\\Windows\\..\\Desktop',
    'D:\\Windows',
    'C:\\Users\\Local',
  ])(
    'rejects an invalid SystemRoot %j instead of searching PATH',
    async root => {
      process.env.SystemRoot = root;
      const probe = probeResult('chvm-processor-architecture=9\r\n');
      await expect(assertHistoricalNativeHost()).rejects.toThrow(hostError);
      expect(probe).not.toHaveBeenCalled();
    }
  );

  it('uses the fixed stock local processor query and accepts a consistent native x64 result', async () => {
    const probe = probeResult(
      'chvm-processor-architecture=9\r\nchvm-processor-architecture=9\r\n'
    );
    await expect(assertHistoricalNativeHost()).resolves.toBeUndefined();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        expect.stringContaining(
          "CimCmdlets\\Get-CimInstance -Namespace 'root/cimv2' -ClassName 'Win32_Processor'"
        ),
      ],
      {
        encoding: 'utf8',
        timeout: 8000,
        maxBuffer: 4096,
        shell: false,
        windowsHide: true,
        cwd: 'C:\\Windows\\System32',
        env: {
          SystemRoot: 'C:\\Windows',
          WINDIR: 'C:\\Windows',
          PATH: 'C:\\Windows\\System32',
          PSModulePath:
            'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules',
        },
      },
      expect.any(Function)
    );
  });

  it.each([
    'chvm-processor-architecture=12\r\n',
    'chvm-processor-architecture=9\r\nchvm-processor-architecture=12\r\n',
    'chvm-processor-architecture=0\r\n',
    '',
    'chvm-processor-architecture=9\r\nUnexpected output\r\n',
    'chvm-processor-architecture=90',
  ])('fails closed on inconclusive processor output %j', async stdout => {
    probeResult(stdout);
    await expect(assertHistoricalNativeHost()).rejects.toThrow(hostError);
  });

  it('fails closed on probe failure or stderr, even if stdout looks valid', async () => {
    const probe = probeResult(
      'chvm-processor-architecture=9\r\n',
      '',
      new Error('WMI unavailable')
    );
    await expect(assertHistoricalNativeHost()).rejects.toThrow(hostError);
    probe.mockRestore();
    probeResult('chvm-processor-architecture=9\r\n', 'Warning');
    await expect(assertHistoricalNativeHost()).rejects.toThrow(hostError);
  });
});
