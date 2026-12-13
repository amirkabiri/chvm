import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';

// This function is embedded as a CJS preload in the disposable runner. It
// replaces keyboard input and transport only. The installed CLI owns the
// actual feedback command, reader invocation, preview and SDK serialization.
function preload() {
  const a = require('node:assert/strict');
  const { EventEmitter } = require('node:events');
  const fs = require('node:fs');
  const trace = (event, data) => fs.appendFileSync(process.env.CONSENT_TRACE, JSON.stringify({ event, data }) + '\n');
  const deny = () => { trace('unexpected-network'); throw new Error('Offline consent fixture denied I/O'); };
  require('node:net').Socket.prototype.connect = deny;
  require('node:tls').connect = deny;
  require('node:http').request = deny;
  globalThis.fetch = deny;

  for (const stream of [process.stdin, process.stdout]) {
    Object.defineProperty(stream, 'isTTY', { value: process.env.CONSENT_TTY === 'yes' });
  }
  const answers = JSON.parse(process.env.CONSENT_ANSWERS);
  const prompts = [
    'One-line feedback: ',
    'Type include to add these lines, or press Enter to leave them out: ',
    'Type send to submit it, or press Enter to cancel: ',
  ];
  let lastAnswer;
  let asked = 0;
  require('node:readline').createInterface = options => {
    a.equal(options.input, process.stdin);
    a.equal(options.output, process.stdout);
    const rl = new EventEmitter();
    rl.question = (prompt, callback) => {
      const index = prompts.indexOf(prompt);
      a.ok(index >= 0, 'recognizable feedback prompt');
      trace('ask', index);
      a.ok(asked < answers.length, 'unexpected feedback prompt');
      lastAnswer = answers[asked++];
      setImmediate(() => {
        if (lastAnswer === null) rl.emit('close'); // deterministic EOF at the active question
        else callback(lastAnswer);
      });
    };
    rl.close = () => rl.emit('close');
    return rl;
  };
  require('node:https').request = (url, options, done) => {
    if (url.origin + url.pathname !== process.env.CONSENT_MOCK_INGRESS ||
        url.username || url.password || url.hash || options.method !== 'POST' || options.agent !== false) return deny();
    a.equal(lastAnswer, 'send', 'no request before exact confirmation');
    a.equal(options.headers['content-type'], 'application/x-sentry-envelope');
    const request = new EventEmitter();
    request.end = body => {
      a.equal(options.headers['content-length'], Buffer.byteLength(body));
      const lines = Buffer.from(body).toString('utf8').trimEnd().split('\n');
      a.equal(lines.length, 3);
      a.deepEqual(JSON.parse(lines[1]), { type: 'feedback' });
      const value = JSON.parse(lines[2]);
      a.deepEqual(Object.keys(value).sort(), ['contexts', 'environment', 'event_id', 'platform', 'release', 'timestamp', 'type']);
      const expected = process.env.CONSENT_EXPECTED;
      a.equal(value.type, 'feedback');
      a.deepEqual(value.contexts, { feedback: { message: expected, source: 'custom' } });
      a.match(value.event_id, /^[0-9a-f]{32}$/);
      a.equal(JSON.parse(lines[0]).event_id, value.event_id);
      a.ok(!lines[2].includes(process.env.CONSENT_FORBIDDEN));
      trace('mock-feedback', value.contexts.feedback.message);
      const res = new EventEmitter();
      res.statusCode = 200;
      res.resume = () => setImmediate(() => res.emit('end'));
      setImmediate(() => done(res));
    };
    return request;
  };
  const cp = require('node:child_process');
  const spawn = cp.spawnSync;
  cp.spawnSync = (exe, args, options) => {
    a.equal(exe, process.env.CONSENT_EXE);
    a.deepEqual(args, []);
    a.equal(options.shell, false);
    a.equal(options.windowsHide, true);
    a.equal(options.timeout, 2400);
    a.ok(Object.keys(options.env).every(name => name === 'SystemRoot'));
    a.deepEqual([...options.input], [67, 72, 1, 1, 0, 0, 0, 0, 0, 0]);
    const child = spawn(exe, args, options);
    a.ifError(child.error);
    a.equal(child.status, 0);
    a.equal(child.signal, null);
    a.equal(child.stdout.length, 45);
    a.equal(child.stderr.length, 0);
    a.throws(() => process.kill(child.pid, 0), e => e.code === 'ESRCH');
    trace('read-only-helper-reaped');
    return child;
  };
  process.once('exit', code => {
    trace('exit', code);
    a.equal(asked, answers.length, 'every scripted response consumed');
  });
  require('node:module').syncBuiltinESMExports();
}

export function exerciseFeedbackConsent({ scratch, home, installed, ordinary, exactExe, envelope, bad, good, forbidden }) {
  const text = 'Synthetic résumé: startup took longer';
  const excerpt = 'Recent chvm command diagnostics (newest first):\n' +
    '- update | command-failed | ' + (bad[2] | bad[3] << 8) * 100 + ' ms\n' +
    '- update | ok | ' + (good[2] | good[3] << 8) * 100 + ' ms';
  const payload = text + '\n\n' + excerpt;
  const script = path.join(scratch, 'simulated readline and mock Sentry.cjs');
  writeFileSync(script, '(' + preload.toString() + ')();\n', { flag: 'wx' });
  let next = 0;
  function run({ artifact = installed, mode = 'joined', interactive = true, answers, expected, status = 0, events }) {
    const trace = path.join(scratch, 'consent-' + next++ + '.jsonl');
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(node_options|force_color|no_color|https?_proxy|all_proxy|no_proxy|chvm_)/i.test(key)));
    const result = spawnSync(process.execPath, ['--require', script, path.join(artifact.dir, 'cli.cjs'), 'feedback'], {
      cwd: home, encoding: 'utf8', timeout: 12000, windowsHide: true, shell: false,
      env: { ...env, CHVM_ERROR_REPORTING: '0', CHVM_DISABLE_UPDATE_CHECK: '1',
        CHVM_PRIVATE_UPDATE_NATIVE_MODE: mode, CI: 'true', NO_COLOR: '1', NO_PROXY: '*',
        CONSENT_TTY: interactive ? 'yes' : 'no', CONSENT_TRACE: trace, CONSENT_EXE: exactExe,
        CONSENT_MOCK_INGRESS: envelope, CONSENT_ANSWERS: JSON.stringify(answers),
        CONSENT_EXPECTED: expected ?? '', CONSENT_FORBIDDEN: forbidden },
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.equal(result.status, status);
    assert.equal(result.stderr, '');
    assert.ok(!result.stdout.includes(forbidden) && !result.stdout.includes(home) && !result.stdout.includes(exactExe));
    const observed = readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(observed, [...events, { event: 'exit', data: status }]);
    const output = result.stdout.replaceAll('\r\n', '\n');
    if (expected !== undefined) {
      assert.ok(output.includes('Text to send: ' + expected + '\nSentry accepted your feedback.\n'));
    } else {
      assert.ok(output.includes('Nothing was sent.'));
    }
    return output;
  }
  const ask = data => ({ event: 'ask', data });
  const read = { event: 'read-only-helper-reaped' };
  const send = data => ({ event: 'mock-feedback', data });
  const ordinaryText = run({ artifact: ordinary, answers: [text, 'send'], expected: text, events: [ask(0), ask(2), send(text)] });
  assert.ok(ordinaryText.includes('No command history will be attached.'));
  assert.equal(run({ mode: 'omit', answers: [text, 'send'], expected: text, events: [ask(0), ask(2), send(text)] }), ordinaryText);
  run({ interactive: false, answers: [], status: 1, events: [] });
  run({ answers: [null], events: [ask(0)] });
  const included = run({ answers: [text, 'include', 'send'], expected: payload, events: [ask(0), read, ask(1), ask(2), send(payload)] });
  assert.ok(included.includes('Optional local diagnostics to include:\n' + excerpt + '\n'));
  const omitted = run({ answers: [text, '', 'send'], expected: text, events: [ask(0), read, ask(1), ask(2), send(text)] });
  assert.ok(omitted.includes(excerpt) && !omitted.includes('Text to send: ' + payload));
  const canceled = run({ answers: [text, 'include', ''], events: [ask(0), read, ask(1), ask(2)] });
  assert.ok(canceled.includes('Text to send: ' + payload + '\n'));
  run({ answers: [text, null], events: [ask(0), read, ask(1)] });
  run({ answers: [text, 'include', null], events: [ask(0), read, ask(1), ask(2)] });
  console.log('Private Windows feedback: real installed command read two normalized native rows; explicit include and send delivered one exact preview to a local mock; omit, cancel and EOF controls preserved consent.');
}
