import { afterEach, describe, expect, it } from '@jest/globals';
import {
  getChromiumPlatformPrefix,
  getPlatformInfo,
  isMacOSArm,
  isWindows,
} from '../../src/lib/platform-check.js';

interface Target {
  platform: NodeJS.Platform;
  arch: NodeJS.Architecture;
  prefix: 'Mac_Arm' | 'Win_x64' | null;
}

const targets: Target[] = [
  { platform: 'darwin', arch: 'arm64', prefix: 'Mac_Arm' },
  { platform: 'win32', arch: 'x64', prefix: 'Win_x64' },
  { platform: 'darwin', arch: 'x64', prefix: null },
  { platform: 'win32', arch: 'arm64', prefix: null },
  { platform: 'win32', arch: 'ia32', prefix: null },
  { platform: 'linux', arch: 'x64', prefix: null },
  { platform: 'linux', arch: 'arm64', prefix: null },
];

describe('managed Chromium snapshot targets (simulated platform values)', () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const originalArch = Object.getOwnPropertyDescriptor(process, 'arch')!;
  afterEach(() => {
    Object.defineProperty(process, 'platform', originalPlatform);
    Object.defineProperty(process, 'arch', originalArch);
  });

  it.each(targets)('reports managed support and snapshot prefix for $platform/$arch', ({
    platform, arch, prefix,
  }) => {
    Object.defineProperty(process, 'platform', { ...originalPlatform, value: platform });
    Object.defineProperty(process, 'arch', { ...originalArch, value: arch });

    expect(getPlatformInfo()).toEqual({ platform, arch, isSupported: prefix !== null });
    expect(isMacOSArm()).toBe(prefix === 'Mac_Arm');
    expect(isWindows()).toBe(prefix === 'Win_x64');
    if (prefix) {
      expect(getChromiumPlatformPrefix()).toBe(prefix);
    } else {
      expect(() => getChromiumPlatformPrefix()).toThrow(`Unsupported platform: ${platform} ${arch}`);
    }
  });
});
