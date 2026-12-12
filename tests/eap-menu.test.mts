import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PassThrough } from 'node:stream';
import type { ReadStream, WriteStream } from 'node:tty';
import { chooseChecklist } from '../src/lib/terminal-checklist.js';
import { runEarlyAccessMenu } from '../src/commands/eap.js';
import { readEapChoice, saveEapChoice } from '../src/lib/eap-preferences.js';

const id = 'apple-silicon-chromium';
test('the menu saves changed items only on confirmation and leaves disabled and piped items alone', async () => {
  const rows: Array<[string, boolean]> = [];
  const messages: string[] = [];
  const feature = { id, label: 'Preview', description: 'Local test', enabled: false } as const;
  const io = {
    interactive: true,
    features: [feature],
    save: async (key: typeof id, value: boolean) => { rows.push([key, value]); },
    write: (line: string) => messages.push(line),
  };
  for (const answer of [undefined, [], [false]]) {
    await runEarlyAccessMenu({ ...io, choose: async () => answer });
  }
  assert.deepEqual(rows, []);
  for (const options of [
    { ...io, interactive: false },
    { ...io, features: [{ ...feature, unavailable: 'unsupported' }] },
    { ...io, features: [{ ...feature, override: true, enabled: true }] },
  ]) {
    await runEarlyAccessMenu({ ...options, choose: async () => { throw Error('Unexpected prompt'); } });
  }
  await runEarlyAccessMenu({ ...io, choose: async () => [true] });
  await runEarlyAccessMenu({ ...io, features: [{ ...feature, enabled: true }], choose: async () => [false] });
  assert.deepEqual(rows, [[id, true], [id, false]]);
  assert.match(messages.join('\n'), /\[ \] Preview/);
  assert.match(messages.join('\n'), /Preview: On\./);
});

test('the keyboard checklist moves over disabled rows, toggles independently, and restores the terminal', async () => {
  const run = async (keys: string[]) => {
    const input = Object.assign(new PassThrough(), {
      isRaw: false,
      setRawMode(value: boolean) { this.isRaw = value; },
    });
    const output = new PassThrough();
    let screen = '';
    output.on('data', bytes => { screen += String(bytes); });
    const items = [
      { label: 'First', description: 'first detail', checked: false },
      { label: 'Locked', description: 'locked detail', checked: true, disabled: 'locked' },
      { label: 'Last', description: 'last detail', checked: true },
    ];
    const pending = chooseChecklist('Early Access', items,
      input as unknown as ReadStream, output as unknown as WriteStream);
    assert.equal(input.isRaw, true);
    for (const name of keys) input.emit('keypress', '', { name });
    const result = await pending;
    assert.equal(input.isRaw, false);
    assert.equal(input.listenerCount('keypress'), 0);
    assert.match(screen, /\x1b\[\?25h\x1b\[\?1049l$/);
    assert.deepEqual(items.map(item => item.checked), [false, true, true]);
    return { result, screen };
  };
  const saved = await run(['space', 'down', 'space', 'return']);
  assert.deepEqual(saved.result, [true, true, false]);
  assert.match(saved.screen, /> \[x\] First/);
  assert.match(saved.screen, /> \[ \] Last/);
  assert.doesNotMatch(saved.screen, /> .*Locked/);
  assert.equal((await run(['space', 'escape'])).result, undefined);
  assert.deepEqual((await run(['paste-start', 'space', 'return', 'paste-end', 'return'])).result, [false, true, true]);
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
