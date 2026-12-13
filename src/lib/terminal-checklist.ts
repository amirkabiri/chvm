import { emitKeypressEvents, type Key } from 'node:readline';
import type { ReadStream, WriteStream } from 'node:tty';

export interface ChecklistItem {
  label: string;
  description: string;
  checked: boolean;
  disabled?: string;
}

/** Return pending selections only on Enter. Everything else leaves storage alone. */
export function chooseChecklist(
  title: string,
  items: readonly ChecklistItem[],
  input: ReadStream = process.stdin,
  output: WriteStream = process.stdout,
): Promise<readonly boolean[] | undefined> {
  const enabled = items.flatMap((item, index) => item.disabled ? [] : [index]);
  if (enabled.length === 0) return Promise.resolve(undefined);
  const checked = items.map(item => item.checked);
  let cursor = 0;
  let pasting = false;
  const draw = () => {
    const rows = items.map((item, index) =>
      `${enabled[cursor] === index ? '>' : ' '} [${checked[index] ? 'x' : ' '}] ${item.label}` +
      (item.disabled ? ` (${item.disabled})` : ''));
    const current = items[enabled[cursor]];
    output.write('\x1b[H\x1b[2J' + [
      title, '', ...rows, '', current.description, '',
      'Up/Down: move   Space: toggle   Enter: save   Esc: cancel', '',
    ].join('\n'));
  };

  return new Promise((resolve, reject) => {
    const wasRaw = input.isRaw;
    let active = false;
    const cleanup = () => {
      input.removeListener('keypress', onKey);
      input.removeListener('end', onEnd);
      input.removeListener('close', onEnd);
      input.removeListener('error', onError);
      output.removeListener('resize', draw);
      process.removeListener('SIGINT', onInterrupt);
      process.removeListener('SIGTERM', onTerminate);
      input.pause();
      if (active) {
        try { input.setRawMode(wasRaw); } finally {
          output.write('\x1b[?2004l\x1b[?25h\x1b[?1049l');
        }
      }
    };
    const finish = (save: boolean, exitCode?: number) => {
      try {
        cleanup();
        if (exitCode !== undefined) process.exitCode = exitCode;
        resolve(save ? checked : undefined);
      } catch (error) {
        reject(error);
      }
    };
    const onEnd = () => finish(false);
    const onInterrupt = () => finish(false, 130);
    const onTerminate = () => finish(false, 143);
    const onError = (error: Error) => {
      try { cleanup(); } catch { /* Preserve the original error. */ }
      reject(error);
    };
    function onKey(_text: string, key?: Key) {
      if (!key) return;
      if (key.ctrl && key.name === 'c') return onInterrupt();
      if (key.name === 'paste-start') { pasting = true; return; }
      if (key.name === 'paste-end') { pasting = false; return; }
      if (pasting) return;
      // Node marks a standalone Escape as meta after the escape-sequence timeout.
      if (key.name === 'escape' && (key.sequence === '\x1b' || key.sequence === undefined)) return finish(false);
      if (key.meta || key.ctrl) return;
      switch (key.name) {
        case 'return': case 'enter': return finish(true);
        case 'up': cursor = (cursor + enabled.length - 1) % enabled.length; break;
        case 'down': cursor = (cursor + 1) % enabled.length; break;
        case 'space': checked[enabled[cursor]] = !checked[enabled[cursor]]; break;
        default: return;
      }
      try { draw(); } catch (error) { onError(error as Error); }
    }
    try {
      emitKeypressEvents(input);
      input.setRawMode(true);
      active = true;
      input.on('keypress', onKey);
      input.once('end', onEnd);
      input.once('close', onEnd);
      input.once('error', onError);
      output.on('resize', draw);
      process.once('SIGINT', onInterrupt);
      process.once('SIGTERM', onTerminate);
      output.write('\x1b[?1049h\x1b[?25l\x1b[?2004h');
      draw();
      input.resume();
    } catch (error) {
      onError(error as Error);
    }
  });
}
