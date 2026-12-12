import { describe, expect, it } from '@jest/globals';
import {
  m80SoftwareRenderingFlags,
  m80SoftwareRenderingVersion,
} from '../../src/lib/apple-silicon-rendering.js';

const m80 = { version: '80.0.3987.0', revision: '722274' };
const intel = { architecture: 'x86_64' };

describe('Mac Chromium 80 opt-in software rendering', () => {
  it.each(['80', '80.0.3987.0', '722274'])('maps %s to the reviewed version', (selector) => {
    expect(m80SoftwareRenderingVersion(selector, true, false)).toBe(m80.version);
  });

  it.each(['latest', '70', '80.0', '80.0.3987.149', '80\n', ' 80'])('rejects non-exact selector %s', (selector) => {
    expect(() => m80SoftwareRenderingVersion(selector, true, false)).toThrow('only supports the exact');
  });

  it('rejects non-preview hosts and web-security overrides', () => {
    expect(() => m80SoftwareRenderingVersion('80', false, false)).toThrow('only supports the exact');
    expect(() => m80SoftwareRenderingVersion('80', true, true)).toThrow('retain normal browser security');
  });

  it('adds only the two graphics flags to the exact existing Intel pin', () => {
    expect(m80SoftwareRenderingFlags(m80, intel)).toEqual(['--disable-gpu', '--disable-software-rasterizer']);
    expect(() => m80SoftwareRenderingFlags(m80, undefined)).toThrow('reviewed Intel');
    expect(() => m80SoftwareRenderingFlags(m80, { architecture: 'arm64' })).toThrow('reviewed Intel');
    expect(() => m80SoftwareRenderingFlags({ ...m80, revision: '722275' }, intel)).toThrow('reviewed Intel');
    expect(() => m80SoftwareRenderingFlags({ ...m80, version: '80.0.3987.149' }, intel)).toThrow('reviewed Intel');
  });
});
