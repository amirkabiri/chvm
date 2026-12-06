const assert = require('node:assert/strict');
const fs = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');
const { defineConfig } = require('cypress');

const retained = new Set([
  '--headless', '--window-size', '--force-device-scale-factor',
  '--remote-debugging-port', '--remote-debugging-address', '--proxy-server',
  '--host-resolver-rules', '--disable-background-networking', '--no-first-run',
  '--proxy-bypass-list', '--enable-automation',
]);
const split = arg => arg.split('=', 1)[0];
const internal = new Set([...retained, '--user-data-dir', '--disk-cache-dir']);
const chromiumGenerated = new Set(['--noerrdialogs', '--ozone-platform=headless', '--flag-switches-begin', '--flag-switches-end']);
const loopback = '127.0.0.1';

async function withLocalBrowser(debugFlag, exercise) {
  const port = Number(debugFlag.slice('--remote-debugging-port='.length));
  assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
  const origin = 'http://127.0.0.1:' + port;
  const { webSocketDebuggerUrl } = await fetch(origin + '/json/version', {
    signal: AbortSignal.timeout(3_000),
  }).then(response => {
    assert.ok(response.ok, 'Chrome debugging endpoint did not respond');
    return response.json();
  });
  const ws = new URL(webSocketDebuggerUrl);
  assert.equal(ws.origin, 'ws://127.0.0.1:' + port, 'Expected a private loopback endpoint');
  assert.ok(ws.pathname.startsWith('/devtools/browser/'));
  const client = new WebSocket(ws);
  let nextId = 0;
  try {
    await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error('Chrome debugging connection timed out')), 3_000);
      client.addEventListener('open', () => { clearTimeout(deadline); resolve(); }, { once: true });
      client.addEventListener('error', () => { clearTimeout(deadline); reject(new Error('Chrome debugging connection failed')); }, { once: true });
    });
    async function request(method, params, sessionId) {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const deadline = setTimeout(() => {
          client.removeEventListener('message', onMessage);
          reject(new Error('Chrome debugging request timed out: ' + method));
        }, 3_000);
        function onMessage({ data }) {
          const reply = JSON.parse(data);
          if (reply.id !== id) return;
          clearTimeout(deadline);
          client.removeEventListener('message', onMessage);
          if (reply.error) reject(new Error(method + ': ' + reply.error.message));
          else resolve(reply.result);
        }
        client.addEventListener('message', onMessage);
        client.send(JSON.stringify({ id, method, params, sessionId }));
      });
    }
    return await exercise(request);
  } finally {
    client.close();
  }
}

module.exports = defineConfig({
  chromeWebSecurity: true,
  expose: { expectedVersion: process.env.LAB_CHROME_VERSION, expectedCanvasMode: process.env.LAB_CANVAS_MODE },
  video: false,
  screenshotOnRunFailure: false,
  e2e: {
    baseUrl: process.env.LAB_ORIGIN,
    specPattern: 'interaction.cy.js',
    supportFile: false,
    setupNodeEvents(on) {
      let debugFlag;
      const binary = fs.realpathSync(process.env.LAB_CHROME);
      on('before:browser:launch', (browser, launch) => {
        assert.equal(browser.family, 'chromium');
        assert.equal(fs.realpathSync(browser.path), binary);
        assert.equal(browser.version, process.env.LAB_CHROME_VERSION);
        // The Cypress Chrome launcher supplies security exceptions by default. Keep
        // only the options needed for the controlled test and the local framework.
        launch.args = launch.args.filter(arg => retained.has(split(arg)) &&
          !['--host-resolver-rules', '--disable-background-networking', '--no-first-run', '--proxy-bypass-list'].includes(split(arg)));
        debugFlag = launch.args.find(arg => /^--remote-debugging-port=\d+$/.test(arg));
        assert.ok(debugFlag);
        assert.ok(launch.args.includes('--remote-debugging-address=' + loopback));
        assert.ok(launch.args.includes('--headless=new'));
        for (const arg of launch.args.filter(arg => split(arg) === '--proxy-server')) {
          const value = arg.slice('--proxy-server='.length);
          const url = new URL(value.includes('://') ? value : 'http://' + value);
          assert.equal(url.hostname, loopback, 'Cypress proxy must be local');
          if (!launch.args.includes('--proxy-bypass-list=<-loopback>')) {
            launch.args.push('--proxy-bypass-list=<-loopback>');
          }
        }
        launch.args.push(
          '--disable-background-networking', '--no-first-run',
          '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'
        );
        console.log('Cypress target Chrome options:', launch.args.map(split).join(' '));
        return launch;
      });
      on('task', {
        async assertFinalChromeArgs() {
          assert.ok(debugFlag, 'Browser-launch hook did not run');
          return withLocalBrowser(debugFlag, async request => {
            const actual = await request('Browser.getBrowserCommandLine');
            assert.equal(fs.realpathSync(actual.arguments[0]), binary);
            assert.ok(actual.arguments.includes(debugFlag));
            console.log('Live target Chrome option names:', actual.arguments.slice(1).map(split).join(' '));
            for (const arg of actual.arguments.slice(1)) {
              assert.ok(arg === 'about:blank' || chromiumGenerated.has(arg) ||
                /^--ozone-override-screen-size=\d+[,x]\d+$/.test(arg) ||
                /^--use-angle=swiftshader(?:-webgl)?$/.test(arg) || internal.has(split(arg)), 'Unexpected flag on the running Chrome: ' + split(arg));
            }
            const version = await request('Browser.getVersion');
            assert.equal(version.product.split('/').at(-1), process.env.LAB_CHROME_VERSION);
            const { targetId } = await request('Target.createTarget', { url: 'chrome://sandbox/' });
            try {
              const { sessionId } = await request('Target.attachToTarget', { targetId, flatten: true });
              let status;
              for (let i = 0; i < 20; i++) {
                ({ result: { value: status } } = await request('Runtime.evaluate', {
                  expression: "document.body?.innerText ?? ''",
                  returnByValue: true,
                }, sessionId));
                if (/You are adequately sandboxed/i.test(status)) break;
                await sleep(100);
              }
              assert.match(status, /You are adequately sandboxed/i);
            } finally {
              await request('Target.closeTarget', { targetId });
            }
            console.log('Verified live target Chrome: ' + version.product + ', sandbox active, args: ' + actual.arguments.slice(1).map(split).join(' '));
            return true;
          });
        },
      });
    },
  },
});
