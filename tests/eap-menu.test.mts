import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runEarlyAccessMenu } from '../src/commands/eap.js';
import { readEapChoice, saveEapChoice } from '../src/lib/eap-preferences.js';

const id = 'apple-silicon-chromium';
test('the menu saves only a selected supported feature; Enter, EOF, and invalid input cancel', async () => {
  const rows: Array<[string, boolean]> = [];
  const messages: string[] = [];
  const feature = { id, label: 'Preview', description: 'Local test', enabled: false } as const;
  const io = {
    interactive: true,
    features: [feature],
    save: async (key: typeof id, value: boolean) => { rows.push([key, value]); },
    write: (line: string) => messages.push(line),
  };
  for (const answer of ['', undefined, '0', '2', '1,2']) {
    await runEarlyAccessMenu({ ...io, ask: async () => answer });
  }
  assert.deepEqual(rows, []);
  for (const options of [
    { ...io, interactive: false },
    { ...io, features: [{ ...feature, unavailable: 'unsupported' }] },
    { ...io, features: [{ ...feature, override: true, enabled: true }] },
  ]) {
    await runEarlyAccessMenu({ ...options, ask: async () => { throw Error('Unexpected prompt'); } });
  }
  await runEarlyAccessMenu({ ...io, ask: async () => '1' });
  await runEarlyAccessMenu({ ...io, features: [{ ...feature, enabled: true }], ask: async () => '1' });
  assert.deepEqual(rows, [[id, true], [id, false]]);
  assert.match(messages.join('\n'), /1\. Preview \[Off\]/);
  assert.match(messages.join('\n'), /Preview: On\./);
});

test('preferences save in the intended home, refuse nonprivate files and do not follow symlinks',
  { skip: !process.getuid }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'chvm-eap-preferences-'));
    const home = join(root, 'chvm');
    const other = join(root, 'other');
    const setting = join(home, '.eap-apple-silicon-chromium');
    try {
      await saveEapChoice(home, id, true);
      assert.equal(await readEapChoice(home, id), true);
      await saveEapChoice(home, id, false);
      assert.equal(await readEapChoice(home, id), false);
      await chmod(setting, 0o644);
      await assert.rejects(readEapChoice(home, id));
      await assert.rejects(saveEapChoice(home, id, true));
      await rm(setting);
      await writeFile(other, 'on\n', { mode: 0o600 });
      await symlink(other, setting);
      await assert.rejects(readEapChoice(home, id));
      await assert.rejects(saveEapChoice(home, id, true));
      assert.equal(await readFile(other, 'utf8'), 'on\n');
      assert.equal(await readEapChoice(root, id), undefined);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
