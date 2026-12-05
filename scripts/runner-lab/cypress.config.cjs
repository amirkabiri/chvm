const assert = require('node:assert/strict');
const fs = require('node:fs');
const { defineConfig } = require('cypress');

const retained = new Set([
  '--headless', '--window-size', '--force-device-scale-factor',
  '--remote-debugging-port', '--remote-debugging-address', '--proxy-server',
  '--host-resolver-rules', '--disable-background-networking', '--no-first-run',
  '--proxy-bypass-list', '--enable-automation',
]);
const split = arg => arg.split('=', 1)[0];
const internal = new Set([...retained, '--user-data-dir', '--disk-cache-dir']);
const loopback = '127.0.0.1';

module.exports = defineConfig({
  chromeWebSecurity: true,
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
        assertFinalChromeArgs() {
          assert.ok(debugFlag, 'Browser-launch hook did not run');
          for (const pid of fs.readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
            let args;
            try {
              if (fs.realpathSync('/proc/' + pid + '/exe') !== binary) continue;
              args = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\0').filter(Boolean).slice(1);
            } catch (error) {
              if (['ENOENT', 'EACCES', 'EPERM', 'ESRCH'].includes(error.code)) continue;
              throw error;
            }
            if (!args.includes(debugFlag) || args.some(arg => arg.startsWith('--type='))) continue;
            for (const arg of args) {
              assert.ok(arg === 'about:blank' || internal.has(split(arg)), 'Unexpected flag on the running Chrome: ' + split(arg));
            }
            console.log('Verified live Chrome options:', args.map(split).join(' '));
            return true;
          }
          throw new Error('Could not verify the live Chrome process arguments');
        },
      });
    },
  },
});
