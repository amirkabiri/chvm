// Build, seal, pack and install a private-only test package; no registry access.
import { strict as assert } from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const npmCli = process.env.CHVM_PROOF_NPM_CLI;
const actualLocal = process.env.CHVM_PROOF_KNOWN_LOCAL;
const argv = process.argv.slice(2);
assert.equal(argv.length, 3, 'expected scratch path, compiled fixture and exact source revision');
const [scratchArg, binaryPath, sourceCommit] = argv;
const scratch = fs.realpathSync(scratchArg);
const fixture = path.join(actualLocal, 'chvm-diag-pack-proof-v1');
const base = path.dirname(fileURLToPath(import.meta.url));
const checkoutSource = path.join(base, 'helper.cpp');
const template = fs.readFileSync(path.join(base,'bridge.cjs'), 'utf8');
const name = '@chvm-research/windows-history-proof';
const label = '0.0.0-private';
const MAGIC = Buffer.from([67,72,1]);
const read = Buffer.from([67,72,1,1,0,0,0,0,0,0]);
const row1 = Buffer.from([1,0,23,0,0]);
const row2 = Buffer.from([2,1,17,0,2]);
const hash = b => createHash('sha256').update(b).digest('hex');
const sha512 = b => 'sha512-'+createHash('sha512').update(b).digest('base64');
const req = createRequire(import.meta.url);
assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
assert.match(sourceCommit, /^[a-f0-9]{40}$/);
assert.ok(actualLocal && npmCli && path.isAbsolute(npmCli));
assert.equal(fs.existsSync(fixture), false, 'never reuse existing stock or personal state');
if (Object.hasOwn(process.env,'CHVM_HOME')) delete process.env.CHVM_HOME;

function npm(args, cwd) {
  return execFileSync(process.execPath, [npmCli, ...args], {
    cwd, encoding:'utf8', timeout:35000, windowsHide:true,
    env:{...process.env, npm_config_offline:'true', npm_config_audit:'false',
      npm_config_fund:'false', npm_config_cache:path.join(scratch,'npm cache'),
      npm_config_ignore_scripts:'true', npm_config_registry:'http://127.0.0.1:9'},
  });
}

function build(dir) {
  fs.mkdirSync(dir, {recursive:true});
  const dist = path.join(dir,'dist');
  fs.rmSync(dist,{recursive:true,force:true});
  fs.mkdirSync(dist);
  fs.writeFileSync(path.join(dir,'package.json'), JSON.stringify({
    name, version:label, private:true, main:'dist/index.cjs', files:['dist'],
  })+'\n');
  fs.writeFileSync(path.join(dist,'index.cjs'),template);
  assert.equal(fs.existsSync(path.join(dist,'history-win-x64.exe')),false);
  return dist;
}
const baseline = path.join(scratch,'build no helper');
const emptyDist = build(baseline);
const baselineBridge = req(path.join(emptyDist,'index.cjs'));
assert.deepEqual(baselineBridge.invoke(read),{available:false,reason:'no-helper'});
assert.equal(baselineBridge.supports('linux','x64'),false);
assert.equal(baselineBridge.supports('win32','arm64'),false);
assert.equal(baselineBridge.supports('win32','x64'),true);
assert.equal(fs.existsSync(fixture),false);

const stage = path.join(scratch,'staged private package');
const stageDist = build(stage);
const marker = 'const IDENTITY = null; /* CHVM_INJECT_EXACT_NATIVE_IDENTITY */';
assert.equal(template.split(marker).length,2);
const bytes = fs.readFileSync(binaryPath);
assert.ok(bytes.length > 4096 && bytes.length < 2*1024*1024);
const pe = bytes.readUInt32LE(0x3c);
assert.equal(bytes.readUInt16LE(0),0x5a4d);
assert.equal(bytes.readUInt32LE(pe),0x00004550);
assert.equal(bytes.readUInt16LE(pe+4),0x8664);
assert.equal(bytes.readUInt16LE(pe+24),0x020b);
const blob = {
  sha256:hash(bytes), size:bytes.length, sourceSha256:hash(fs.readFileSync(checkoutSource)),
  sourceCommit, immutableContract:'win32-native-amd64-fixed-pipes-v1',
  signing:'unsigned-private-fixture',
};
const stagedExe = path.join(stageDist,'history-win-x64.exe');
fs.writeFileSync(stagedExe, bytes, {flag:'wx'});
assert.deepEqual(fs.readFileSync(stagedExe),bytes);
const entry = template.replace(marker,'const IDENTITY = '+JSON.stringify(blob)+';');
fs.writeFileSync(path.join(stageDist,'index.cjs'), entry);
assert.deepEqual(req(path.join(stageDist,'index.cjs')).identity,blob);

const box = path.join(scratch,'sealed artifact space');
fs.mkdirSync(box);
const [packed] = JSON.parse(npm(['pack','--offline','--json','--ignore-scripts','--pack-destination',box],stage));
const tar = path.join(box,packed.filename);
assert.equal(path.dirname(tar),box);
const manifest = packed.files.map(f=>f.path).sort();
assert.deepEqual(manifest,['dist/history-win-x64.exe','dist/index.cjs','package.json']);
assert.equal(sha512(fs.readFileSync(tar)),packed.integrity);
const installed = path.join(scratch, 'clean install path with spaces');
fs.mkdirSync(installed);
fs.writeFileSync(path.join(installed,'package.json'),'{"private":true}\n');
npm(['install','--offline','--ignore-scripts','--no-audit','--no-fund','--no-package-lock','--no-save',tar],installed);
const installedRoot = path.join(installed,'node_modules','@chvm-research','windows-history-proof');
const installedExe = path.join(installedRoot,'dist','history-win-x64.exe');
const installedEntry = path.join(installedRoot,'dist','index.cjs');
assert.deepEqual(fs.readFileSync(installedExe),bytes);
assert.equal(fs.readFileSync(installedEntry,'utf8'),entry);
const bridge = req(installedEntry);
assert.deepEqual(bridge.identity,blob);

function reply(result, status, rows=Buffer.alloc(0)) {
  assert.equal(result.available,true);
  const b = result.reply;
  assert.equal(b.length,45);
  assert.deepEqual(b.subarray(0,3),MAGIC);
  assert.equal(b[3],status);
  assert.equal(b[4],rows.length/5);
  assert.deepEqual(b.subarray(5,5+rows.length),rows);
  assert.ok(!b.subarray(5+rows.length).some(Boolean));
}
function direct(args, input, env = process.env) {
  return spawnSync(installedExe,args,{input,env,maxBuffer:128,timeout:2400,windowsHide:true,shell:false});
}
function write(bytes) {
  return Buffer.concat([MAGIC,Buffer.from([2]),bytes,Buffer.from([0])]);
}
const percentile=(xs, fraction)=>xs.slice().sort((a,b)=>a-b)[Math.ceil(xs.length*fraction)-1].toFixed(2);


const callerFixture=path.join(base,'handoff-parent.cjs');
const markerText='fixture-user-content-never-logged-924003';

function runParent(entryPath, mode, code, row) {
  const begin=performance.now();
  const result=spawnSync(process.execPath,[callerFixture,entryPath,mode,String(code),row.toString('hex'),markerText],{
    env:{...process.env,CHVM_SYNTHETIC_PRIVATE_TEXT:markerText},
    timeout:3000,maxBuffer:65536,windowsHide:true,shell:false,
  });
  assert.ifError(result.error);
  assert.equal(result.signal,null);
  assert.equal(result.status,code,'ordinary command exit preserved');
  assert.equal(result.stdout.toString(),'ordinary fixture stdout\n');
  assert.equal(result.stderr.toString(),'ordinary fixture stderr\n');
  return performance.now()-begin;
}

async function eventually(expected) {
  const deadline=performance.now()+2000;
  for (;;) {
    const result=bridge.invoke(read);
    assert.equal(result.available,true);
    assert.equal(result.reply[3],0);
    if (result.reply[4]===expected.length/5 &&
        result.reply.subarray(5,5+expected.length).equals(expected)) {
      reply(result,0,expected);
      return;
    }
    assert.ok(performance.now()<deadline,'short-lived parent row did not arrive');
    await delay(10);
  }
}

async function busyStorage(expected) {
  const holder=spawn('pwsh.exe',['-NoLogo','-NoProfile','-NonInteractive','-File',
    path.join(base,'hold-lock.ps1'),path.join(fixture,'lock')],{
    stdio:['pipe','pipe','pipe'],windowsHide:true,shell:false,
  });
  const exited=once(holder,'exit');
  let error='';
  holder.stderr.setEncoding('utf8');
  holder.stderr.on('data', data=>{if(error.length<512) error+=(data.slice(0,512-error.length));});
  try {
    let stdout='';
    const ready=new Promise((resolve,reject)=>{
      holder.once('error',reject);
      holder.stdout.setEncoding('utf8');
      holder.stdout.on('data', piece=>{
        stdout+=piece;
        if (stdout==='locked\r\n' || stdout==='locked\n') resolve();
        else if (stdout.length>16) reject(new Error('unexpected lock readiness'));
      });
    });
    await Promise.race([ready,exited.then(()=>{throw new Error('fixture lock exited: '+error);}),
      delay(4000).then(()=>{throw new Error('lock readiness timed out');})]);
    const files=['slot-a','slot-b'];
    const intact=files.map(f=>fs.readFileSync(path.join(fixture,f)));
    const start=performance.now();
    reply(bridge.invoke(write(row1)),3);
    assert.ok(performance.now()-start<2000,'busy writer did not return within bounded invocation');
    reply(bridge.invoke(read),0,expected);
    for (let n=0;n<files.length;n++) assert.deepEqual(fs.readFileSync(path.join(fixture,files[n])),intact[n]);
    holder.stdin.end('release\n');
    const [code,signal]=await Promise.race([exited,delay(3500).then(()=>{throw new Error('lock release timed out');})]);
    assert.equal(code,0,error);
    assert.equal(signal,null);
  } finally {
    if (holder.exitCode===null && holder.signalCode===null) {
      holder.kill();
      await exited.catch(()=>{});
    }
  }
}


function cleanup() {
  if (!fs.existsSync(fixture)) return;
  const own = fs.lstatSync(fixture);
  assert.ok(own.isDirectory() && !own.isSymbolicLink(), 'clean only the owned ordinary directory');
  assert.equal(path.relative(actualLocal,fs.realpathSync.native(fixture)).toLowerCase(),
               'chvm-diag-pack-proof-v1');
  const entries = fs.readdirSync(fixture).sort();
  assert.deepEqual(entries,['lock','slot-a','slot-b'], 'never remove an unexpected object');
  for (const x of entries) {
    const file=path.join(fixture,x);
    const st=fs.lstatSync(file);
    assert.ok(st.isFile() && !st.isSymbolicLink() && st.nlink===1 && st.size<=92);
    fs.unlinkSync(file);
  }
  fs.rmdirSync(fixture);
}

try {
  for (const argument of ['--make-fixture','--drop-fixture','--fixture-interrupt','--ipc']) {
    const r=direct([argument],write(row1));
    assert.equal(r.status,2); assert.equal(r.stdout.length,0); assert.equal(r.stderr.length,0);
  }
  const custom = path.join(scratch,'unqualified custom home');
  const refusal=direct([],write(row1),{...process.env,CHVM_HOME:custom});
  assert.equal(refusal.status,0);
  reply({available:true,reply:refusal.stdout},4);
  process.env.CHVM_HOME=custom;
  assert.deepEqual(bridge.invoke(write(row1)),{available:false,reason:'unsupported-home'});
  assert.deepEqual(bridge.handoff(write(row1)),{queued:false,reason:'unsupported-home'});
  delete process.env.CHVM_HOME;
  assert.equal(fs.existsSync(custom),false);
  reply(bridge.invoke(read),0);
  assert.equal(fs.existsSync(fixture),false,'read missing store never creates it');

  const altered=Buffer.from(bytes); altered[altered.length-1] ^= 1;
  fs.writeFileSync(installedExe,altered);
  assert.deepEqual(bridge.invoke(write(row1)),{available:false,reason:'untrusted-helper'});
  assert.deepEqual(bridge.handoff(write(row1)),{queued:false,reason:'untrusted-helper'});
  assert.equal(fs.existsSync(fixture),false, 'modified image never launched');
  fs.unlinkSync(installedExe);
  assert.deepEqual(bridge.invoke(write(row1)),{available:false,reason:'untrusted-helper'});
  assert.equal(fs.existsSync(fixture),false,'absent sealed image stays off');
  const alternate = path.join(scratch,'same bytes outside package.exe');
  fs.writeFileSync(alternate,bytes);
  fs.linkSync(alternate,installedExe);
  assert.deepEqual(bridge.invoke(write(row1)),{available:false,reason:'untrusted-helper'});
  assert.equal(fs.existsSync(fixture),false,'outside-linked image stays off even with same bytes');
  fs.unlinkSync(installedExe);
  fs.writeFileSync(installedExe,bytes,{flag:'wx'});
  assert.deepEqual(fs.readFileSync(installedExe),bytes);

  reply(bridge.invoke(write(row1)),0);
  reply(bridge.invoke(write(row2)),0);
  const expected=Buffer.concat([row1,row2]);
  reply(bridge.invoke(read),0,expected);
  assert.equal(hash(fs.readFileSync(installedExe)),blob.sha256);

  await busyStorage(expected);
  assert.deepEqual(bridge.handoff(Buffer.alloc(10)),{queued:false,reason:'bad-frame'});
  let timeline=expected;
  const baselineTime=[],handoffTime=[];
  for(let turn=0;turn<6;turn++){
    const code=turn%2===0 ? 0 : 7;
    const row=code===0 ? Buffer.from([1,0,41+turn,0,0]) : Buffer.from([2,1,41+turn,0,2]);
    if (turn%2===0) baselineTime.push(runParent(path.join(emptyDist,'index.cjs'),'absent',code,row));
    handoffTime.push(runParent(installedEntry,'native',code,row));
    timeline=Buffer.concat([timeline,row]).subarray(-40);
    await eventually(timeline);
    if (turn%2!==0) baselineTime.push(runParent(path.join(emptyDist,'index.cjs'),'absent',code,row));
    reply(bridge.invoke(read),0,timeline);
  }
  const fixtureFiles=['slot-a','slot-b'];
  for (const file of fixtureFiles) {
    const raw=fs.readFileSync(path.join(fixture,file));
    assert.ok(raw.length<=92 && !raw.includes(Buffer.from(markerText)) &&
              !raw.includes(Buffer.from(installedRoot)));
  }
  console.log('Installed handoff: six short-lived beforeExit producers, exact bounded rows, unchanged stdout/stderr and exits 0/7; busy lock and invalid/substituted transport left state intact.');
  console.log('Short-lived fixture envelope ms only (six alternating samples per lane): no-helper p50/p95='+
    percentile(baselineTime,0.5)+'/'+percentile(baselineTime,0.95)+
    ', queued p50/p95='+percentile(handoffTime,0.5)+'/'+percentile(handoffTime,0.95));
} finally {
  cleanup();
}
assert.equal(fs.existsSync(fixture),false);
console.log('Unsigned private package only: installed native image and wrapper from exact local pack, no production Node collector or feedback transport.');
console.log('Binding source commit='+sourceCommit+' source sha256='+blob.sourceSha256+' executable sha256='+blob.sha256+' tar '+packed.integrity);
