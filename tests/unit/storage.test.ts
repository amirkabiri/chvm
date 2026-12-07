import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import fs from 'fs';
import promises from 'node:fs/promises';
import os from 'os';
import { basename, dirname, join } from 'path';

// Mock chvm home for testing
let testChvmDir: string;

describe('Unit: storage module', () => {
  beforeEach(() => {
    testChvmDir = fs.mkdtempSync(join(os.tmpdir(), 'chvm-storage-test-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (testChvmDir && fs.existsSync(testChvmDir)) {
      fs.rmSync(testChvmDir, { recursive: true, force: true });
    }
  });

  describe('getChvmHome', () => {
    it('should return CHVM_HOME env if set', async () => {
      process.env.CHVM_HOME = testChvmDir;

      const { getChvmHome } = await import('../../src/lib/storage.js');
      const home = getChvmHome();

      expect(home).toBe(testChvmDir);
      delete process.env.CHVM_HOME;
    });

    it('should return ~/.chvm by default', async () => {
      delete process.env.CHVM_HOME;

      const { getChvmHome } = await import('../../src/lib/storage.js');
      const home = getChvmHome();

      expect(home).toContain('.chvm');
    });
  });

  describe('ensureChvmDir', () => {
    it('should create chvm directory structure', async () => {
      const { ensureChvmDir } = await import('../../src/lib/storage.js');

      await ensureChvmDir(testChvmDir);

      expect(fs.existsSync(testChvmDir)).toBe(true);
      expect(fs.existsSync(join(testChvmDir, 'installs'))).toBe(true);
      expect(fs.existsSync(join(testChvmDir, 'profiles'))).toBe(true);
      expect(fs.existsSync(join(testChvmDir, 'tmp'))).toBe(true);
      expect(fs.existsSync(join(testChvmDir, 'logs'))).toBe(true);
    });
  });

  describe('readAvailableVersions', () => {
    it('should return empty array when file does not exist', async () => {
      const { readAvailableVersions } = await import(
        '../../src/lib/storage.js'
      );

      const versions = await readAvailableVersions(testChvmDir);

      expect(Array.isArray(versions)).toBe(true);
      expect(versions.length).toBe(0);
    });

    it('should parse and return available.json', async () => {
      const availablePath = join(testChvmDir, 'available.json');
      const mockData = [
        {
          version: '92.0.4515.159',
          revision: '882387',
          platform: 'Mac_Arm',
          channel: 'Stable',
          hasVersion: true,
        },
      ];

      fs.writeFileSync(availablePath, JSON.stringify(mockData, null, 2));

      const { readAvailableVersions } = await import(
        '../../src/lib/storage.js'
      );
      const versions = await readAvailableVersions(testChvmDir);

      expect(versions).toEqual(mockData);
    });

    it('preserves metadata, legacy revision-only rows, and catalogs with no rows', async () => {
      const availablePath = join(testChvmDir, 'available.json');
      const { readAvailableVersions } = await import('../../src/lib/storage.js');
      const snapshot = { version: '', chromium_main_branch_position: 882387 };
      const unmapped = { version: '92.0.4515.159', chromium_main_branch_position: null, channel: 'Stable' };
      const metadata = { ...unmapped, chromium_main_branch_position: 882388, hashes: { chromium: 'test' } };

      for (const rows of [[], [snapshot, unmapped, metadata]]) {
        const bytes = JSON.stringify(rows, null, 2) + '\n';
        fs.writeFileSync(availablePath, bytes);
        await expect(readAvailableVersions(testChvmDir)).resolves.toEqual(rows);
        expect(fs.readFileSync(availablePath, 'utf8')).toBe(bytes);
      }
    });

    it.each([
      ['syntax', 'invalid json {{{'],
      ['object instead of an array', '{}'],
      ['null row', '[null]'],
      ['array row', '[[]]'],
      ['missing label', '[{"chromium_main_branch_position":882387}]'],
      ['non-string label', '[{"version":null,"chromium_main_branch_position":882387}]'],
      ['old unlabeled row', '[{"version":null,"revision":"882387","channel":null,"platform":"Mac_Arm","hasVersion":false}]'],
      ['missing branch position', '[{"version":"92.0.4515.159"}]'],
      ['string branch position', '[{"version":"92.0.4515.159","chromium_main_branch_position":"882387"}]'],
      ['zero branch position', '[{"version":"92.0.4515.159","chromium_main_branch_position":0}]'],
      ['fractional branch position', '[{"version":"92.0.4515.159","chromium_main_branch_position":12.5}]'],
      ['unsafe branch position', '[{"version":"92.0.4515.159","chromium_main_branch_position":9007199254740992}]'],
      ['blank label and null branch position', '[{"version":"","chromium_main_branch_position":null}]'],
      ['invalid channel', '[{"version":"92.0.4515.159","chromium_main_branch_position":882387,"channel":42}]'],
    ])('rejects %s with a recovery command and preserves the file', async (_label, bytes) => {
      const availablePath = join(testChvmDir, 'available.json');
      fs.writeFileSync(availablePath, bytes);
      const { readAvailableVersions } = await import('../../src/lib/storage.js');

      await expect(readAvailableVersions(testChvmDir)).rejects.toThrow(/available\.json.*chvm update --force/);
      expect(fs.readFileSync(availablePath, 'utf8')).toBe(bytes);
    });

    it('does not mistake a non-ENOENT read error for an absent file', async () => {
      const availablePath = join(testChvmDir, 'available.json');
      const bytes = '[]\n';
      fs.writeFileSync(availablePath, bytes);
      const { readAvailableVersions } = await import('../../src/lib/storage.js');
      const error = Object.assign(new Error('simulated cache read failure'), { code: 'EACCES' });
      const original = promises.open;
      jest.spyOn(promises, 'open').mockImplementation((...args) =>
        args[0] === availablePath ? Promise.reject(error) : original(...args)
      );

      await expect(readAvailableVersions(testChvmDir)).rejects.toThrow(/available\.json.*permissions/);
      expect(fs.readFileSync(availablePath, 'utf8')).toBe(bytes);
    });
  });

  describe('readInstalledRegistry', () => {
    it('should return empty object when file does not exist', async () => {
      const { readInstalledRegistry } = await import(
        '../../src/lib/storage.js'
      );

      const installed = await readInstalledRegistry(testChvmDir);

      expect(installed).toEqual({});
    });

    it.each(['EACCES', 'EIO'] as const)('does not mistake a %s registry read failure for an absent file', async code => {
      const installedPath = join(testChvmDir, 'installed.json');
      const original = promises.open;
      const error = Object.assign(new Error('simulated registry read failure'), { code });
      const { readInstalledRegistry } = await import('../../src/lib/storage.js');
      jest.spyOn(promises, 'open').mockImplementation((...args) =>
        args[0] === installedPath ? Promise.reject(error) : original(...args)
      );

      await expect(readInstalledRegistry(testChvmDir)).rejects.toBe(error);
    });

    it('accepts the exact byte limit and rejects an extra byte without decoding or writing', async () => {
      const { MAX_CHROMIUM_REGISTRY_BYTES, ChromiumRegistryTooLarge } =
        await import('../../src/lib/installed-registry-encoding.js');
      const { readInstalledRegistry } = await import('../../src/lib/storage.js');
      const path = join(testChvmDir, 'installed.json');
      const source = '{}'.padEnd(MAX_CHROMIUM_REGISTRY_BYTES, ' ');
      fs.writeFileSync(path, source, 'utf8');
      await expect(readInstalledRegistry(testChvmDir)).resolves.toEqual({});
      fs.appendFileSync(path, ' ');
      const decode = jest.fn();
      await expect(readInstalledRegistry(testChvmDir, decode)).rejects.toBeInstanceOf(ChromiumRegistryTooLarge);
      expect(decode).not.toHaveBeenCalled();
      expect(fs.readFileSync(path, 'utf8')).toBe(source + ' ');
    });

    it('stops at the byte limit if the regular registry grows after stat', async () => {
      const { MAX_CHROMIUM_REGISTRY_BYTES, ChromiumRegistryTooLarge } =
        await import('../../src/lib/installed-registry-encoding.js');
      const { readInstalledRegistry } = await import('../../src/lib/storage.js');
      const path = join(testChvmDir, 'installed.json');
      const source = '{}'.padEnd(MAX_CHROMIUM_REGISTRY_BYTES, ' ');
      fs.writeFileSync(path, source, 'utf8');
      const file = await promises.open(path, 'r');
      const originalStat = file.stat.bind(file);
      jest.spyOn(file, 'stat').mockImplementationOnce(async () => {
        const info = await originalStat();
        fs.appendFileSync(path, ' ');
        return info;
      });
      const close = jest.spyOn(file, 'close');
      jest.spyOn(promises, 'open').mockResolvedValueOnce(file);
      try {
        await expect(readInstalledRegistry(testChvmDir)).rejects.toBeInstanceOf(ChromiumRegistryTooLarge);
        expect(close).toHaveBeenCalledTimes(1);
        expect(fs.readFileSync(path, 'utf8')).toBe(source + ' ');
      } finally {
        if (close.mock.calls.length === 0) await file.close();
      }
    });

    it('does not interpret a decoder error as a missing file', async () => {
      fs.writeFileSync(join(testChvmDir, 'installed.json'), '{}');
      const error = Object.assign(new Error('simulated decoder failure'), { code: 'ENOENT' });
      const { readInstalledRegistry } = await import('../../src/lib/storage.js');

      await expect(readInstalledRegistry(testChvmDir, () => { throw error; })).rejects.toBe(error);
    });

    it('should parse and return installed.json', async () => {
      const installedPath = join(testChvmDir, 'installed.json');
      const mockData = {
        '92.0.4515.159': {
          revision: '882387',
          path: '/path/to/app',
          installedAt: '2025-10-01T00:00:00Z',
          size: 116242173,
        },
      };

      fs.writeFileSync(installedPath, JSON.stringify(mockData, null, 2));

      const { readInstalledRegistry } = await import(
        '../../src/lib/storage.js'
      );
      const installed = await readInstalledRegistry(testChvmDir);

      expect(installed).toEqual(mockData);
    });
  });

  describe('writeInstalledVersions', () => {
    const original = '{  "91.0.4472.124": {"revision":"870763","path":"prior fixture","installedAt":"2025-09-01T00:00:00Z","size":110} }\n';
    const next = {
      '92.0.4515.159': {
        revision: '882387',
        path: '/path/to/app',
        installedAt: '2025-10-01T00:00:00Z',
        size: 116242173,
      },
    };

    function isStage(path: unknown): path is string {
      return typeof path === 'string' && dirname(path) === testChvmDir &&
        basename(path).startsWith('.installed.json-');
    }

    it('replaces the registry with complete JSON and literal dotted keys', async () => {
      const { writeInstalledVersions } = await import('../../src/lib/storage.js');
      const installed = join(testChvmDir, 'installed.json');
      fs.writeFileSync(installed, original);
      await writeInstalledVersions(testChvmDir, next);
      expect(fs.readFileSync(installed, 'utf8')).toBe(JSON.stringify(next, null, 2));
      expect(fs.readdirSync(testChvmDir)).toEqual(['installed.json']);
    });

    it('leaves the old bytes untouched when writing the stage partially fails', async () => {
      const { writeInstalledVersions } = await import('../../src/lib/storage.js');
      const installed = join(testChvmDir, 'installed.json');
      fs.writeFileSync(installed, original);
      const error = Object.assign(new Error('simulated partial receipt write'), { code: 'ENOSPC' });
      const realOpen = promises.open;
      const partial = jest.fn();
      jest.spyOn(promises, 'open').mockImplementation(async (path, ...args) => {
        const handle = await realOpen(path, ...args);
        if (isStage(path)) {
          const write = handle.writeFile.bind(handle);
          handle.writeFile = async () => {
            await write('{"interrupted":', 'utf8');
            partial();
            throw error;
          };
        }
        return handle;
      });

      await expect(writeInstalledVersions(testChvmDir, next)).rejects.toBe(error);
      expect(partial).toHaveBeenCalledTimes(1);
      expect(fs.readFileSync(installed, 'utf8')).toBe(original);
      expect(fs.readdirSync(testChvmDir)).toEqual(['installed.json']);
    });

    it('preserves the old registry and original rename error if stage cleanup also fails', async () => {
      const { writeInstalledVersions } = await import('../../src/lib/storage.js');
      const installed = join(testChvmDir, 'installed.json');
      fs.writeFileSync(installed, original);
      const error = Object.assign(new Error('simulated receipt replacement failure'), { code: 'EACCES' });
      const cleanupError = new Error('simulated staged file cleanup failure');
      const realRename = promises.rename;
      const realRemove = promises.rm;
      const cleanup = jest.fn();
      jest.spyOn(promises, 'rename').mockImplementation(async (from, to) => {
        if (isStage(from) && to === installed) {
          expect(fs.readFileSync(from, 'utf8')).toBe(JSON.stringify(next, null, 2));
          expect(fs.readFileSync(installed, 'utf8')).toBe(original);
          throw error;
        }
        return realRename(from, to);
      });
      jest.spyOn(promises, 'rm').mockImplementation(async (path, options) => {
        if (isStage(path)) {
          cleanup();
          throw cleanupError;
        }
        return realRemove(path, options);
      });

      await expect(writeInstalledVersions(testChvmDir, next)).rejects.toBe(error);
      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(fs.readFileSync(installed, 'utf8')).toBe(original);
    });

    it('refuses an existing registry reported as shared before staging', async () => {
      const { writeInstalledVersions } = await import('../../src/lib/storage.js');
      const installed = join(testChvmDir, 'installed.json');
      fs.writeFileSync(installed, original);
      const realStat = promises.lstat;
      jest.spyOn(promises, 'lstat').mockImplementation(async (...args: Parameters<typeof promises.lstat>) => {
        const result = await realStat(...args);
        return args[0] === installed ? Object.assign(result, { nlink: 2 }) : result;
      });
      const open = jest.spyOn(promises, 'open');

      await expect(writeInstalledVersions(testChvmDir, next)).rejects.toThrow('direct, unshared file');
      expect(open).not.toHaveBeenCalled();
      expect(fs.readFileSync(installed, 'utf8')).toBe(original);
    });
  });

  describe('addInstalledVersion', () => {
    it('should add a version to installed.json', async () => {
      const { addInstalledVersion, readInstalledRegistry } = await import(
        '../../src/lib/storage.js'
      );

      await addInstalledVersion(testChvmDir, {
        version: '92.0.4515.159',
        revision: '882387',
        path: '/path/to/app',
        size: 116242173,
      });

      const installed = await readInstalledRegistry(testChvmDir);

      expect(installed).toHaveProperty(['92.0.4515.159'], {
        revision: '882387', path: '/path/to/app', size: 116242173, installedAt: expect.any(String),
      });
    });

    it('should merge with existing installed versions', async () => {
      const installedPath = join(testChvmDir, 'installed.json');
      fs.writeFileSync(
        installedPath,
        JSON.stringify(
          {
            '91.0.4472.124': {
              revision: '870763',
              path: '/path/to/app1',
              installedAt: '2025-09-01T00:00:00Z',
              size: 110000000,
            },
          },
          null,
          2
        )
      );

      const { addInstalledVersion, readInstalledRegistry } = await import(
        '../../src/lib/storage.js'
      );

      await addInstalledVersion(testChvmDir, {
        version: '92.0.4515.159',
        revision: '882387',
        path: '/path/to/app2',
        size: 116242173,
      });

      const installed = await readInstalledRegistry(testChvmDir);

      expect(installed).toHaveProperty(['91.0.4472.124']);
      expect(installed).toHaveProperty(['92.0.4515.159']);
    });
  });

  describe('installed registry mutation boundary', () => {
    const version = '92.0.4515.159';
    const newReceipt = { version, revision: '882387', path: '/fixture/app', size: 5 };

    it.each([
      ['array envelope', '[  null  ]'],
      ['scalar envelope', ' 42 '],
      ['duplicate receipt label', '{"92.0.4515.159":null,"92.0.4515.159":null}'],
      ['duplicate receipt identity', '{"legacy":{"revision":"123","revision":"124"}}'],
    ])('does not rewrite a registry with %s via either writer', async (_kind, bytes) => {
      const { addInstalledVersion, removeInstalledVersion } = await import('../../src/lib/storage.js');
      const path = join(testChvmDir, 'installed.json');
      for (const mutate of [
        () => addInstalledVersion(testChvmDir, newReceipt),
        () => removeInstalledVersion(testChvmDir, version),
      ]) {
        fs.writeFileSync(path, bytes);
        await expect(mutate()).rejects.toThrow(/invalid|ambiguous/i);
        expect(fs.readFileSync(path, 'utf8')).toBe(bytes);
        expect(fs.readdirSync(testChvmDir)).toEqual(['installed.json']);
      }
    });

    it('preserves unrelated legacy entries without asserting current receipt fields', async () => {
      const { addInstalledVersion, removeInstalledVersion } = await import('../../src/lib/storage.js');
      const path = join(testChvmDir, 'installed.json');
      const legacy = { miscellaneous: ['unrecognized', null], note: { old: true } };
      fs.writeFileSync(path, JSON.stringify(legacy));
      await addInstalledVersion(testChvmDir, newReceipt);
      expect(JSON.parse(fs.readFileSync(path, 'utf8'))).toEqual({
        ...legacy,
        [version]: { revision: '882387', path: '/fixture/app', size: 5, installedAt: expect.any(String) },
      });
      await removeInstalledVersion(testChvmDir, version);
      expect(JSON.parse(fs.readFileSync(path, 'utf8'))).toEqual(legacy);
    });
  });

  describe('removeInstalledVersion', () => {
    it('should remove a version from installed.json', async () => {
      const installedPath = join(testChvmDir, 'installed.json');
      fs.writeFileSync(
        installedPath,
        JSON.stringify(
          {
            '92.0.4515.159': {
              revision: '882387',
              path: '/path/to/app',
              installedAt: '2025-10-01T00:00:00Z',
              size: 116242173,
            },
          },
          null,
          2
        )
      );

      const { removeInstalledVersion, readInstalledRegistry } = await import(
        '../../src/lib/storage.js'
      );

      await removeInstalledVersion(testChvmDir, '92.0.4515.159');

      const installed = await readInstalledRegistry(testChvmDir);

      expect(installed).not.toHaveProperty(['92.0.4515.159']);
    });

    it('should not fail if version does not exist', async () => {
      const { removeInstalledVersion } = await import(
        '../../src/lib/storage.js'
      );

      await expect(
        removeInstalledVersion(testChvmDir, 'nonexistent')
      ).resolves.not.toThrow();
    });
  });
});
