import { describe, expect, it } from '@jest/globals';
import {
  discoverSystemBrowsers, type BrowserDiscoveryIO, type DiscoveryHost,
} from '../../src/lib/system-browser-discovery.js';

const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const safari = '/System/Applications/Safari.app';
const preview = '/Applications/Safari Technology Preview.app';
const powerShell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const winHost: DiscoveryHost = {
  platform: 'win32', arch: 'x64', osRelease: '10.0.26100',
  env: { 'ProgramFiles(x86)': 'C:\\Program Files (x86)', SystemRoot: 'C:\\Windows' },
};
const macHost: DiscoveryHost = { platform: 'darwin', arch: 'arm64', osRelease: '24.0.0', env: {} };

function pe(machine = 0x8664) {
  const bytes = Buffer.alloc(90);
  bytes.writeUInt16LE(0x5a4d, 0);
  bytes.writeUInt32LE(64, 60);
  bytes.writeUInt32LE(0x00004550, 64);
  bytes.writeUInt16LE(machine, 68);
  bytes.writeUInt16LE(0x020b, 88);
  return bytes;
}

function universalMachO() {
  const bytes = Buffer.alloc(48);
  bytes.writeUInt32BE(0xcafebabe, 0);
  bytes.writeUInt32BE(2, 4);
  bytes.writeUInt32BE(0x01000007, 8);
  bytes.writeUInt32BE(0x0100000c, 28);
  return bytes;
}

function thinMachO(cpu: number) {
  const bytes = Buffer.alloc(8);
  bytes.writeUInt32LE(0xfeedfacf, 0);
  bytes.writeUInt32LE(cpu, 4);
  return bytes;
}

function fixtures({
  paths = {},
  binaries = {},
  invoke,
}: {
  paths?: Record<string, string>;
  binaries?: Record<string, Buffer>;
  invoke?: BrowserDiscoveryIO['run'];
} = {}) {
  const commands: { file: string; argv: string[]; target?: string; env?: NodeJS.ProcessEnv; input?: Buffer }[] = [];
  const reads: { path: string; count: number; direct?: boolean }[] = [];
  const io: BrowserDiscoveryIO = {
    async realpath(path) {
      if (path in paths) return paths[path];
      throw Object.assign(new Error('missing fixture'), { code: 'ENOENT' });
    },
    async read(path, at, count, direct) {
      reads.push({ path, count, direct });
      return binaries[path]?.subarray(at, at + count) ?? Buffer.alloc(0);
    },
    async run(file, argv, env, input) {
      commands.push({ file, argv, target: env?.CHVM_SYSTEM_PROBE_TARGET, env, input });
      if (!invoke) throw new Error('unexpected command');
      return invoke(file, argv, env, input);
    },
  };
  return { io, commands, reads };
}

const edgeVersion = {
  product: 'Microsoft Edge', version: '158.0.4370.61', build: '158.0.4370.61',
  subject: 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US', status: 'Valid',
};

function appleInfo(id: string, file: string) {
  return {
    CFBundleIdentifier: id, CFBundleExecutable: file,
    CFBundleShortVersionString: '27.0', CFBundleVersion: '20625.2.8.18.4',
  };
}

describe('system browser discovery (offline fixtures)', () => {
  it('does not probe on unsupported OS/architectures', async () => {
    const { io, commands } = fixtures();
    for (const host of [{ ...winHost, arch: 'arm64' }, { ...macHost, arch: 'x64' },
      { ...macHost, platform: 'linux' }]) {
      expect((await discoverSystemBrowsers(host, io)).observations).toEqual([]);
    }
    expect(commands).toHaveLength(0);
  });

  it('recognizes signed Windows x64 Edge from metadata without executing it', async () => {
    const { io, commands } = fixtures({
      paths: { [edge]: edge },
      binaries: { [edge]: pe() },
      invoke: async () => JSON.stringify(edgeVersion),
    });
    const host = { ...winHost, env: {
      ...winHost.env, TEMP: 'C:\\Users\\runner\\AppData\\Local\\Temp',
      PSModulePath: 'C:\\untrusted-modules', COR_ENABLE_PROFILING: '1',
      PSExecutionPolicyPreference: 'AllSigned',
    } };
    expect((await discoverSystemBrowsers(host, io)).observations).toEqual([{
      provider: 'edge-system', state: 'found', path: edge, version: '158.0.4370.61',
      build: '158.0.4370.61', artifactArchitectures: ['x64'],
    }]);
    expect(commands).toHaveLength(1);
    expect(commands[0].file).toBe(powerShell);
    expect(commands[0].target).toBe(edge);
    expect(commands[0].argv).toContain('-NonInteractive');
    expect(commands[0].argv).not.toContain(edge);
    expect(commands[0].env).toEqual({
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
      TEMP: 'C:\\Users\\runner\\AppData\\Local\\Temp',
      SystemRoot: 'C:\\Windows',
      windir: 'C:\\Windows',
      SystemDrive: 'C:',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      PATH: 'C:\\Windows\\System32',
      PSModulePath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules',
      PSExecutionPolicyPreference: 'AllSigned',
      CHVM_SYSTEM_PROBE_TARGET: edge,
    });
  });

  it('does not start PowerShell when the system root is missing or noncanonical', async () => {
    const { io, commands } = fixtures({
      paths: { [edge]: edge },
      binaries: { [edge]: pe() },
      invoke: async () => JSON.stringify(edgeVersion),
    });
    for (const SystemRoot of [undefined, 'D:\\Windows', 'C:\\alternate']) {
      const host = { ...winHost, env: { ...winHost.env, SystemRoot } };
      expect((await discoverSystemBrowsers(host, io)).observations).toEqual([{
        provider: 'edge-system', state: 'unverified', reasons: ['path-unreadable'],
      }]);
    }
    expect(commands).toHaveLength(0);
  });

  it('fails closed on a mismatched signer or product', async () => {
    for (const [changes, reason] of [
      [{ subject: 'CN=Other Publisher, O=Other Publisher' }, 'publisher-unverified'],
      [{ status: 'HashMismatch' }, 'signature-unverified'],
      [{ product: 'Other Product' }, 'identity-unverified'],
      [{ version: 'offline' }, 'metadata-unavailable'],
    ] as const) {
      const { io } = fixtures({
        paths: { [edge]: edge },
        binaries: { [edge]: pe() },
        invoke: async () => JSON.stringify({ ...edgeVersion, ...changes }),
      });
      expect((await discoverSystemBrowsers(winHost, io)).observations).toEqual([{
        provider: 'edge-system', state: 'unverified', reasons: [reason],
      }]);
    }
  });

  it('does not inspect an ARM64 Windows executable as x64 Edge', async () => {
    const { io, commands } = fixtures({ paths: { [edge]: edge }, binaries: { [edge]: pe(0xaa64) } });
    expect((await discoverSystemBrowsers(winHost, io)).observations).toEqual([{
      provider: 'edge-system', state: 'unverified', reasons: ['architecture-unverified'],
    }]);
    expect(commands).toHaveLength(0);
  });

  it('reports Safari and STP separately and observes thin or universal binaries', async () => {
    const executable = safari + '/Contents/MacOS/Safari';
    const tpExecutable = preview + '/Contents/MacOS/Safari Technology Preview';
    const { io, commands } = fixtures({
      paths: { [safari]: safari, [preview]: preview, [executable]: executable, [tpExecutable]: tpExecutable },
      binaries: { [executable]: universalMachO(), [tpExecutable]: thinMachO(0x0100000c) },
      invoke: async (file, argv) => {
        if (file === '/usr/bin/codesign') return '';
        return JSON.stringify(argv.at(-1)?.startsWith(preview)
          ? appleInfo('com.apple.SafariTechnologyPreview', 'Safari Technology Preview')
          : appleInfo('com.apple.Safari', 'Safari'));
      },
    });
    expect((await discoverSystemBrowsers(macHost, io)).observations).toEqual([
      { provider: 'safari-system', state: 'found', version: '27.0', build: '20625.2.8.18.4',
        path: safari, artifactArchitectures: ['arm64', 'x64'] },
      { provider: 'safari-tp', state: 'found', version: '27.0', build: '20625.2.8.18.4',
        path: preview, artifactArchitectures: ['arm64'] },
    ]);
    expect(commands.every(({ file }) => file === '/usr/bin/plutil' || file === '/usr/bin/codesign')).toBe(true);
    expect(commands.find(({ argv }) => argv.at(-1) === preview)?.argv)
      .toContain('-R=anchor apple and identifier = "com.apple.SafariTechnologyPreview"');
  });

  it('does not call a missing STP installed or trust an invalid Safari signature', async () => {
    const executable = safari + '/Contents/MacOS/Safari';
    const { io } = fixtures({
      paths: { [safari]: safari, [executable]: executable },
      binaries: { [executable]: thinMachO(0x0100000c) },
      invoke: async (file) => {
        if (file === '/usr/bin/codesign') throw new Error('rejected');
        return JSON.stringify(appleInfo('com.apple.Safari', 'Safari'));
      },
    });
    expect((await discoverSystemBrowsers(macHost, io)).observations).toEqual([
      { provider: 'safari-system', state: 'unverified', reasons: ['signature-unverified'] },
      { provider: 'safari-tp', state: 'not-found' },
    ]);
  });

  it('rejects an executable path outside the resolved Safari bundle before reading it', async () => {
    const executable = safari + '/Contents/MacOS/Safari';
    const { io, commands } = fixtures({
      paths: { [safari]: safari, [executable]: '/private/not-part-of-safari' },
      invoke: async () => JSON.stringify(appleInfo('com.apple.Safari', 'Safari')),
    });
    expect((await discoverSystemBrowsers(macHost, io)).observations[0]).toEqual(
      { provider: 'safari-system', state: 'unverified', reasons: ['identity-unverified'] },
    );
    expect(commands.map(command => command.file)).toEqual(['/usr/bin/plutil']);
  });
});

const firefox = '/Applications/Firefox.app';
const firefoxPlist = firefox + '/Contents/Info.plist';
const firefoxExecutable = firefox + '/Contents/MacOS/firefox';
const firefoxPaths = {
  [firefox]: firefox,
  [firefoxPlist]: firefoxPlist,
  [firefoxExecutable]: firefoxExecutable,
};
const plistFixture = Buffer.from('inert plist bytes');
const firefoxMetadata = {
  ...appleInfo('org.mozilla.firefox', 'firefox'),
  CFBundleShortVersionString: '153.9.0',
  CFBundleVersion: '20261126042010',
};

describe('Apple Silicon installed Firefox discovery', () => {
  const includeFirefox = { includeFirefox: true };

  it('does not change the version 1 probe set or inspect other hosts', async () => {
    const { io, commands } = fixtures({ paths: firefoxPaths });
    const v1 = await discoverSystemBrowsers(macHost, io);
    expect(v1.observations.map(x => x.provider)).toEqual(['safari-system', 'safari-tp']);
    const windows = await discoverSystemBrowsers(winHost, io, includeFirefox);
    expect(windows.observations.map(x => x.provider)).toEqual(['edge-system']);
    const intel = await discoverSystemBrowsers({ ...macHost, arch: 'x64' }, io, includeFirefox);
    expect(intel.observations).toEqual([]);
    expect(commands).toEqual([]);
  });

  it('reports the fixed Firefox app missing without searching elsewhere', async () => {
    const { io, commands, reads } = fixtures({
      paths: { '/Users/fixture/Applications/Firefox.app': '/Users/fixture/Applications/Firefox.app' },
    });
    expect((await discoverSystemBrowsers(macHost, io, includeFirefox)).observations.at(-1))
      .toEqual({ provider: 'firefox-system', state: 'not-found' });
    expect(commands).toEqual([]);
    expect(reads).toEqual([]);
  });

  it('requires the signed Mozilla identifier, bounded metadata and an ARM64 slice', async () => {
    const { io, commands, reads } = fixtures({
      paths: firefoxPaths,
      binaries: { [firefoxPlist]: plistFixture, [firefoxExecutable]: universalMachO() },
      invoke: async file => file === '/usr/bin/plutil' ? JSON.stringify(firefoxMetadata) : '',
    });
    expect((await discoverSystemBrowsers(macHost, io, includeFirefox)).observations.at(-1))
      .toEqual({
        provider: 'firefox-system', state: 'found', version: '153.9.0',
        build: '20261126042010', path: firefox, artifactArchitectures: ['arm64', 'x64'],
      });
    expect(reads.every(item => item.direct === true && item.count <= 65_537)).toBe(true);
    expect(commands.map(item => item.file)).toEqual(['/usr/bin/plutil', '/usr/bin/codesign']);
    expect(commands[0].input).toEqual(plistFixture);
    expect(commands[0].argv).toEqual(['-convert', 'json', '-o', '-', '-']);
    expect(commands[1].argv).toEqual([
      '--verify', '--strict', '--all-architectures',
      '-R=anchor apple generic and identifier = "org.mozilla.firefox" and ' +
        'certificate 1[field.1.2.840.113635.100.6.2.6] and ' +
        'certificate leaf[field.1.2.840.113635.100.6.1.13] and ' +
        'certificate leaf[subject.OU] = "43AQ936H96"',
      firefox,
    ]);
  });

  it('rejects noncanonical bundle, plist and executable paths before reading', async () => {
    for (const link of [firefox, firefoxPlist, firefoxExecutable]) {
      const { io, commands, reads } = fixtures({
        paths: { ...firefoxPaths, [link]: '/private/linked-fixture' },
      });
      expect((await discoverSystemBrowsers(macHost, io, includeFirefox)).observations.at(-1))
        .toEqual({ provider: 'firefox-system', state: 'unverified', reasons: ['identity-unverified'] });
      expect(commands).toEqual([]);
      expect(reads).toEqual([]);
    }
  });

  it('refuses spoofed IDs, invalid versions, no ARM64 slice and wrong signatures', async () => {
    for (const [metadata, binary, rejectsSignature, reason] of [
      [{ ...firefoxMetadata, CFBundleIdentifier: 'org.invalid.firefox' },
        universalMachO(), false, 'identity-unverified'],
      [{ ...firefoxMetadata, CFBundleExecutable: '../fake' },
        universalMachO(), false, 'identity-unverified'],
      [{ ...firefoxMetadata, CFBundleShortVersionString: 'latest' },
        universalMachO(), false, 'metadata-unavailable'],
      [firefoxMetadata, thinMachO(0x01000007), false, 'architecture-unverified'],
      [firefoxMetadata, universalMachO(), true, 'signature-unverified'],
    ] as const) {
      const { io } = fixtures({
        paths: firefoxPaths,
        binaries: { [firefoxPlist]: plistFixture, [firefoxExecutable]: binary },
        invoke: async file => {
          if (file === '/usr/bin/plutil') return JSON.stringify(metadata);
          if (rejectsSignature) throw new Error('signature rejected');
          return '';
        },
      });
      expect((await discoverSystemBrowsers(macHost, io, includeFirefox)).observations.at(-1))
        .toEqual({ provider: 'firefox-system', state: 'unverified', reasons: [reason] });
    }
  });

  it('does not parse a plist beyond its size bound', async () => {
    const { io, commands } = fixtures({
      paths: firefoxPaths, binaries: { [firefoxPlist]: Buffer.alloc(65_537) },
    });
    expect((await discoverSystemBrowsers(macHost, io, includeFirefox)).observations.at(-1))
      .toEqual({ provider: 'firefox-system', state: 'unverified', reasons: ['metadata-unavailable'] });
    expect(commands).toEqual([]);
  });

  it('refuses metadata changed during signature verification', async () => {
    const binaries = { [firefoxPlist]: plistFixture, [firefoxExecutable]: universalMachO() };
    const { io } = fixtures({
      paths: firefoxPaths, binaries,
      invoke: async file => {
        if (file === '/usr/bin/plutil') return JSON.stringify(firefoxMetadata);
        binaries[firefoxPlist] = Buffer.from('changed inert plist bytes');
        return '';
      },
    });
    expect((await discoverSystemBrowsers(macHost, io, includeFirefox)).observations.at(-1))
      .toEqual({ provider: 'firefox-system', state: 'unverified', reasons: ['metadata-unavailable'] });
  });
});
