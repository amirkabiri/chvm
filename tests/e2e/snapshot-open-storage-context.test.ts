import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import AdmZip from 'adm-zip';
import { createCrc32c } from '../../src/lib/crc32c.js';
import { ordinarySnapshotStorageContext } from '../../src/lib/storage.js';
import { cleanupTestDir, createTestDir } from '../helpers/test-utils.js';

// Replace only remote transport. All catalog, receipt, lock, ZIP staging and
// executable lookup operations below run against real disposable files.
const transport = jest.fn<typeof import('../../src/lib/http-transport.js').fetchHttp>();
jest.unstable_mockModule('../../src/lib/http-transport.js', () => ({ fetchHttp: transport }));
const { resolveSnapshotOpen } = await import('../../src/commands/open.js');

const label = '138.0.7204.185';
const selectedRevision = '1465706';
const ordinaryRevision = '1465707';
const mac = process.platform === 'darwin' && process.arch === 'arm64';
const windows = process.platform === 'win32' && process.arch === 'x64';
const executableParts = mac ? ['Contents', 'MacOS', 'Chromium'] : ['chrome.exe'];
const nativeCase = mac || windows ? it : it.skip;
const preference = '.eap-apple-silicon-chromium';

describe('snapshot open storage context with inert filesystem fixtures', () => {
  let temp: string;
  let ordinaryHome: string;
  let snapshotHome: string;
  let savedHome: string | undefined;
  let savedPreview: string | undefined;

  beforeEach(() => {
    temp = realpathSync(createTestDir());
    ordinaryHome = join(temp, 'ordinary home');
    snapshotHome = join(temp, 'alternate snapshot home');
    savedHome = process.env.CHVM_HOME;
    savedPreview = process.env.CHVM_APPLE_SILICON_PREVIEW;
    process.env.CHVM_HOME = ordinaryHome;
    process.env.CHVM_APPLE_SILICON_PREVIEW = '0';
    transport.mockReset();
    transport.mockRejectedValue(new Error('unexpected HTTP request'));
    mkdirSync(snapshotHome);
  });

  afterEach(() => {
    if (savedHome === undefined) delete process.env.CHVM_HOME;
    else process.env.CHVM_HOME = savedHome;
    if (savedPreview === undefined) delete process.env.CHVM_APPLE_SILICON_PREVIEW;
    else process.env.CHVM_APPLE_SILICON_PREVIEW = savedPreview;
    cleanupTestDir(temp);
  });

  function catalog(home: string, revision: string) {
    writeFileSync(join(home, 'available.json'), JSON.stringify([
      { version: label, chromium_main_branch_position: Number(revision), channel: 'Stable' },
    ]));
  }

  function seed(home: string, revision: string, marker: string) {
    const directory = join(home, 'installs', mac ? label + '.app' : label);
    const executable = join(directory, ...executableParts);
    const registry = join(home, 'installed.json');
    mkdirSync(dirname(executable), { recursive: true });
    writeFileSync(executable, marker, { mode: 0o755 });
    const record = JSON.stringify({ [label]: { revision, path: directory } });
    writeFileSync(registry, record);
    return { directory, executable, registry, record };
  }

  it('a missing selection in the alternate home does not create either receipt or ordinary home', async () => {
    catalog(snapshotHome, selectedRevision);
    await expect(resolveSnapshotOpen('1.0.0.0', { snapshotHome, ordinaryHome }))
      .rejects.toThrow('Version "1.0.0.0" not found.');
    expect(existsSync(ordinaryHome)).toBe(false);
    expect(existsSync(join(snapshotHome, 'installed.json'))).toBe(false);
    expect(transport).not.toHaveBeenCalled();
  });

  nativeCase('same four-part label resolves independently without mutating either registry', async () => {
    const ordinary = seed(ordinaryHome, ordinaryRevision, 'ordinary inert file');
    const scoped = seed(snapshotHome, selectedRevision, 'alternate inert file');
    const picked = await resolveSnapshotOpen(label, { snapshotHome, ordinaryHome });
    const normal = await resolveSnapshotOpen(label, ordinarySnapshotStorageContext());
    expect(picked.selected).toEqual({ version: label, revision: selectedRevision });
    expect(picked.executablePath).toBe(realpathSync(scoped.executable));
    expect(normal.selected).toEqual({ version: label, revision: ordinaryRevision });
    expect(normal.executablePath).toBe(realpathSync(ordinary.executable));
    expect(readFileSync(ordinary.registry, 'utf8')).toBe(ordinary.record);
    expect(readFileSync(scoped.registry, 'utf8')).toBe(scoped.record);
    expect(transport).not.toHaveBeenCalled();
  });

  nativeCase('an unrelated malformed ordinary receipt is not consulted for an alternate read', async () => {
    const ordinary = seed(ordinaryHome, ordinaryRevision, 'ordinary inert file');
    const scoped = seed(snapshotHome, selectedRevision, 'alternate inert file');
    const broken = '{"broken":';
    writeFileSync(ordinary.registry, broken);
    const picked = await resolveSnapshotOpen(label, { snapshotHome, ordinaryHome });
    expect(picked.executablePath).toBe(realpathSync(scoped.executable));
    await expect(resolveSnapshotOpen(label, ordinarySnapshotStorageContext())).rejects.toThrow();
    expect(readFileSync(ordinary.registry, 'utf8')).toBe(broken);
    expect(transport).not.toHaveBeenCalled();
  });

  nativeCase('a receipt in the selected home cannot point at the matching ordinary installation', async () => {
    const ordinary = seed(ordinaryHome, selectedRevision, 'ordinary inert file');
    writeFileSync(join(snapshotHome, 'installed.json'), ordinary.record);
    await expect(resolveSnapshotOpen(label, { snapshotHome, ordinaryHome }))
      .rejects.toThrow('The installed Chromium directory does not match its selected label.');
    expect(readFileSync(ordinary.registry, 'utf8')).toBe(ordinary.record);
    expect(existsSync(join(snapshotHome, 'installs'))).toBe(false);
    expect(transport).not.toHaveBeenCalled();
  });

  nativeCase('cold auto-install and readback use the chosen home even if the supplied context changes', async () => {
    const ordinary = seed(ordinaryHome, ordinaryRevision, 'ordinary inert file');
    catalog(ordinaryHome, ordinaryRevision);
    catalog(snapshotHome, selectedRevision);
    writeFileSync(join(ordinaryHome, preference), 'off\n', { mode: 0o600 });
    const archive = new AdmZip();
    const member = mac ? 'chrome-mac/Chromium.app/Contents/MacOS/Chromium' : 'chrome-win/chrome.exe';
    const marker = 'inert archive bytes; never executed';
    archive.addFile(member, Buffer.from(marker));
    const body = archive.toBuffer();
    const crc = createCrc32c();
    crc.update(body);
    const prefix = mac ? 'Mac_Arm' : 'Win_x64';
    const object = prefix + '/' + selectedRevision + '/' + (mac ? 'chrome-mac.zip' : 'chrome-win.zip');
    const generation = '1735689600000000';
    const media = 'https://www.googleapis.com/download/storage/v1/b/chromium-browser-snapshots/o/' +
      encodeURIComponent(object) + '?generation=' + generation + '&alt=media';
    transport.mockImplementation(async input => {
      const url = new URL(input);
      if (url.origin + url.pathname === 'https://www.googleapis.com/storage/v1/b/chromium-browser-snapshots/o' &&
          url.searchParams.get('prefix') === prefix + '/' + selectedRevision + '/') {
        return Response.json({ kind: 'storage#objects', items: [{
          kind: 'storage#object', name: object, mediaLink: media, generation,
          size: String(body.length), crc32c: crc.digestBase64(), updated: '2025-01-01T00:00:00.000Z',
        }] });
      }
      if (url.href === media) {
        return new Response(Uint8Array.from(body), { headers: { 'x-goog-generation': generation } });
      }
      throw new Error('unexpected HTTP request');
    });

    const context = { snapshotHome, ordinaryHome };
    const installed: string[] = [];
    const picked = await resolveSnapshotOpen(selectedRevision, context, revision => {
      installed.push(revision);
      // An outer caller can't retarget the in-flight install or receipt lookup.
      context.snapshotHome = ordinaryHome;
    });
    const written = JSON.parse(readFileSync(join(snapshotHome, 'installed.json'), 'utf8'));
    expect(installed).toEqual([selectedRevision]);
    expect(transport).toHaveBeenCalledTimes(2);
    expect(picked.canonicalHome).toBe(snapshotHome);
    expect(picked.selected).toEqual({ version: label, revision: selectedRevision });
    expect(written[label]).toMatchObject({ revision: selectedRevision, path: picked.directory });
    expect(readFileSync(picked.executablePath, 'utf8')).toBe(marker);
    expect(readFileSync(ordinary.registry, 'utf8')).toBe(ordinary.record);
    expect(readFileSync(ordinary.executable, 'utf8')).toBe('ordinary inert file');
    expect(readFileSync(join(ordinaryHome, preference), 'utf8')).toBe('off\n');
    expect(existsSync(join(ordinaryHome, 'logs', 'chvm.log'))).toBe(true);
    expect(existsSync(join(snapshotHome, 'logs'))).toBe(false);
    expect(existsSync(join(snapshotHome, 'profiles'))).toBe(false);
  });
});
