// Unpublished installed Windows CLI transport check. No browser launch.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile, rename, rmdir, unlink, link, symlink, stat, truncate, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';

const call = promisify(execFile);
assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.GITHUB_REPOSITORY, 'amirkabiri/chvm');
const home = process.env.CHVM_HOME;
const root = dirname(home);
const pkg = join(root,'offline consumer','node_modules','chvm');
const dist = join(pkg,'dist');
const helper = join(dist,'m70-native.exe');
const bin = join(dist,'cli.cjs');
const app = join(home,'installs','70.0.3538.0');
const companion = join(app,'chrome.dll');
const profiles = join(home,'profiles');
const log = join(root,'fixture-spawn-log');
const preload = join(root,'observe-private-handoff.cjs');
const saved = join(root,'parked native.exe');
const aliased = join(root,'native-hardlink.exe');
const parkedDist = join(root,'parked dist');
const expectedHash = process.env.CHVM_M70_HELPER_SHA256;
const manifest = JSON.parse(await readFile(join(pkg,'package.json'),'utf8'));
assert.equal(manifest.private,true);
assert.match(manifest.version,/^[0-9]+\.[0-9]+\.[0-9]+-private\.m70$/);
assert.deepEqual(manifest.scripts,{});
assert.deepEqual((await readdir(dist)).sort(),['cli.cjs','m70-native.exe']);
const helperBytes = await readFile(helper);
assert.equal(createHash('sha256').update(helperBytes).digest('hex'),expectedHash);

await writeFile(preload, [
  "const assert = require('node:assert/strict');",
  "const children = require('node:child_process');",
  "const fs = require('node:fs');",
  "const pn = require('node:path');",
  "const config = " + JSON.stringify({ helper, app, companion, root, profiles, log }) + ";",
  "const note = value => fs.appendFileSync(config.log,value+'\\n');",
  "const original = children.spawn;",
  "const allowed = async name => {",
  "  const moved = pn.join(config.root,'attempted concurrent rename');",
  "  try { await fs.promises.rename(name,moved); }",
  "  catch (error) { assert.ok(['EPERM','EACCES','EBUSY'].includes(error.code)); return; }",
  "  await fs.promises.rename(moved,name);",
  "  throw Error('A verified object could be replaced during the native hold');",
  "};",
  "children.spawn = function(file,args,options) {",
  "  if (typeof file !== 'string' || file.toLowerCase() !== config.helper.toLowerCase()) {",
  "    note('unexpected spawn'); throw Error('Only the sealed helper may spawn in the private transport fixture');",
  "  }",
  "  assert.deepEqual(args,[]); assert.equal(options.shell,false);",
  "  const child = original.call(this,file,args,options);",
  "  note('zero-argument helper '+child.pid);",
  "  const write = child.stdin.write;",
  "  child.stdin.write = function(text,...parts) {",
  "    if (typeof text !== 'string' || !/^CLOSE [0-9a-f]{32}\\n$/.test(text)) return write.apply(this,[text,...parts]);",
  "    note('received native READY');",
  "    const mode = process.env.CHVM_TRANSPORT_FIXTURE_MODE;",
  "    if (mode === 'abort') { note('parent terminated before acknowledgement'); process.exit(91); }",
  "    if (mode !== 'held') return write.apply(this,[text,...parts]);",
  "    (async () => {",
  "      assert.equal((await fs.promises.readdir(config.profiles)).length,1);",
  "      await allowed(config.companion); await allowed(config.app);",
  "      note('runtime and app stayed held until acknowledgement');",
  "      write.apply(this,[text,...parts]);",
  "    })().catch(() => { note('held proof failed'); child.stdin.destroy(); });",
  "    return true;",
  "  };",
  "  return child;",
  "};",
].join('\n'));

const opts = env => ({
  timeout: 9000, windowsHide: true,
  env: {...process.env, CHVM_DISABLE_UPDATE_CHECK:'1', CHVM_ERROR_REPORTING:'0', ...env},
});
const install = (args,env) => call(process.execPath,[bin,...args],opts(env));
const version = (await install(['--version'])).stdout.trim();
assert.equal(version,manifest.version);
const installed = JSON.parse((await install(['which','587811','--json'])).stdout);
assert.equal(installed.versionLabel,'70.0.3538.0');
assert.equal(installed.revision,'587811');
assert.equal(installed.executablePath.toLowerCase(),join(app,'chrome.exe').toLowerCase());
const observed = (args, env) => call(process.execPath,['--require',preload,bin,...args],opts(env));
const empty = async () => assert.deepEqual(await readdir(profiles),[]);
const noLog = async () => assert.rejects(stat(log),{code:'ENOENT'});
const deliberate = /Private Windows M70 validation completed\. Browser launch is intentionally withheld/;
const refusal = /Private Windows M70 validation refused; no browser was launched/;
const runOpen = (mode='normal') => observed(['open','587811'],{CHVM_TRANSPORT_FIXTURE_MODE:mode});
const assertRefuses = (p, pattern, exit=1) => assert.rejects(p, error => error.code === exit && pattern.test(error.stderr));

await assertRefuses(observed(['open','587811'],{CHVM_WINDOWS_HISTORICAL_PREVIEW:'0'}),/preview is unavailable or not enabled/);
await assertRefuses(observed(['open','--disable-cors','587811'],{}),/must retain normal browser security/);
await assertRefuses(observed(['open','587811','--disable-cors'],{}),/must retain normal browser security/);
await noLog();
await empty();

await rename(helper,saved);
try {
  await assertRefuses(runOpen(),refusal);
  await writeFile(helper,'NOT EXECUTABLE: inert same-length transport fixture',{flag:'wx'});
  await truncate(helper,helperBytes.length);
  await assertRefuses(runOpen(),refusal);
} finally {
  await unlink(helper).catch(error => { if (error.code !== 'ENOENT') throw error; });
  await rename(saved,helper);
}
await link(helper,aliased);
try { await assertRefuses(runOpen(),refusal); }
finally { await unlink(aliased); }
await rename(dist,parkedDist);
try {
  await symlink(parkedDist,dist,'junction');
  try { await assertRefuses(runOpen(),refusal); }
  finally { await rmdir(dist); }
} finally { await rename(parkedDist,dist); }
await noLog();
await empty();

for (const invalid of ['--hold','--guest','--seed-foreign','--help']) {
  await assertRefuses(call(helper,[invalid],opts({})),/^$/);
  await empty();
}

const times=[];
for (let i=0;i<5;++i) {
  const t = performance.now();
  await assertRefuses(runOpen(),deliberate);
  times.push(performance.now()-t);
  assert.match(await readFile(log,'utf8'),/^zero-argument helper [0-9]+\nreceived native READY\n$/);
  await unlink(log);
  await empty();
}
times.sort((a,b)=>a-b);
console.log(JSON.stringify({samples:5, installedCliValidationAndDeliberateRefusal:{
  medianMs:Math.round(times[2]), maxMs:Math.round(times[4])},notBrowserLaunch:true}));

await assertRefuses(runOpen('held'),deliberate);
assert.match(await readFile(log,'utf8'),/^zero-argument helper [0-9]+\nreceived native READY\nruntime and app stayed held until acknowledgement\n$/);
await unlink(log);
await empty();

await assertRefuses(runOpen('abort'),/^$/,91);
const killed = /^zero-argument helper ([0-9]+)\nreceived native READY\nparent terminated before acknowledgement\n$/.exec(await readFile(log,'utf8'));
assert.ok(killed);
const pid = Number(killed[1]);
let childRestored = false;
for (let i=0;i<120;i++) {
  const profileNames = await readdir(profiles);
  let alive = false;
  try { alive = process.kill(pid,0); }
  catch (error) { if (error.code !== 'ESRCH') throw error; }
  if (!alive && !profileNames.length) { childRestored = true; break; }
  await wait(25);
}
assert.ok(childRestored,'A terminated parent must leave neither a helper process nor an empty profile.');
await unlink(log);
console.log('Installed private Windows M70 validation: gate/unsafe flags and missing, tampered, linked or redirected helper refused. Native runtime paths stayed held until acknowledgement. Parent disconnect cleaned up. No browser spawn.');
