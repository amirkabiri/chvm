const version = '80.0.3987.0';
const revision = '722274';

export function m80SoftwareRenderingVersion(
  selector: string,
  previewEnabled: boolean,
  disableCors: boolean | undefined,
): string {
  if (disableCors) throw new Error('Preview Chromium must retain normal browser security.');
  if (!previewEnabled || !['80', version, revision].includes(selector)) {
    throw new Error('--software-rendering only supports the exact Chromium 80 Apple Silicon preview.');
  }
  return version;
}

export function m80SoftwareRenderingFlags(
  selected: { version: string; revision: string },
  pin: { architecture: string } | undefined,
): string[] {
  if (selected.version !== version || selected.revision !== revision || pin?.architecture !== 'x86_64') {
    throw new Error('--software-rendering requires the reviewed Intel Chromium 80 snapshot.');
  }
  // M80 selects disabled GL instead of SwiftShader/WebGL with this pair.
  // Keep all sandbox, site isolation and browser security switches unchanged.
  return ['--disable-gpu', '--disable-software-rasterizer'];
}
