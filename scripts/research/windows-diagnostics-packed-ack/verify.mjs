// Windows-only proof. This script patches only the disposable CI checkout,
// restores source and ordinary bundle, and packs only local test artifacts.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

// Wrapper-only observations: the same CLI clock, relative to the spawn call.
function makeWrapperPhases(now) {
  const keys=['spawnCall','nodeSpawn','eligible','stdinEnd','stdinFinish','validatedAck','nodeExit','nodeClose'];
  const times=Object.fromEntries(keys.map(key=>[key,null]));
  let start=null, ackCandidate=null, ackStatus=null;
  return {
    mark(key) {
      if(!Object.hasOwn(times,key)||key==='validatedAck'||times[key]!==null)return;
      if(key==='spawnCall')start=now();
      if(start!==null)times[key]=key==='spawnCall'?0:now()-start;
    },
    ackComplete() {
      if(start!==null&&ackCandidate===null)ackCandidate=now()-start;
    },
    ackValidated(status) {
      // The private bridge's unchanged full-frame and close-time checks already passed.
      if(ackCandidate!==null&&ackStatus===null&&(status===0||status===2)) {
        times.validatedAck=ackCandidate;
        ackStatus=status;
      }
    },
    report() {return {elapsedMs:{...times},ackStatus};},
  };
}

function checkWrapperPhaseReport(value) {
  assert.deepEqual(Object.keys(value),['elapsedMs','ackStatus']);
  assert.deepEqual(Object.keys(value.elapsedMs),Object.keys(makeWrapperPhases(()=>0).report().elapsedMs));
  assert.ok(Object.values(value.elapsedMs).every(v=>v===null||(Number.isFinite(v)&&v>=0)));
  const {spawnCall,validatedAck}=value.elapsedMs;
  assert.ok(spawnCall===null||spawnCall===0);
  assert.ok(value.ackStatus===null||value.ackStatus===0||value.ackStatus===2);
  assert.equal(value.ackStatus===null,validatedAck===null);
  return value;
}

function readWrapperTrace(contents, enabled) {
  const lines=contents.trim().split('\n').map(JSON.parse);
  const wrapped=lines.filter(line=>Object.hasOwn(line,'wrapperPhases'));
  assert.equal(wrapped.length,enabled?1:0);
  if(enabled) {
    assert.deepEqual(Object.keys(wrapped[0]),['wrapperPhases']);
    assert.equal(wrapped[0],lines.at(-2));
  }
  return {events:lines.filter(line=>!Object.hasOwn(line,'wrapperPhases')),
    wrapperPhases:enabled?checkWrapperPhaseReport(wrapped[0].wrapperPhases):null};
}

function wrapperPhaseSelfTest() {
  let tick=100;
  const phases=makeWrapperPhases(()=>tick);
  phases.mark('eligible'); // A marker with no spawn never creates a clock origin.
  phases.mark('spawnCall');
  tick=105; phases.mark('nodeSpawn');
  tick=199; phases.mark('eligible');
  tick=200; phases.mark('stdinEnd');
  tick=201; phases.mark('stdinFinish');
  tick=205; phases.ackComplete();
  assert.equal(phases.report().elapsedMs.validatedAck,null);
  tick=206; phases.mark('nodeExit');
  tick=207; phases.mark('nodeClose'); phases.ackValidated(0);
  phases.mark('stdinEnd'); phases.ackComplete(); phases.ackValidated(2);
  const expected={elapsedMs:{spawnCall:0,nodeSpawn:5,eligible:99,stdinEnd:100,stdinFinish:101,
    validatedAck:105,nodeExit:106,nodeClose:107},ackStatus:0};
  assert.deepEqual(checkWrapperPhaseReport(phases.report()),expected);
  const stall=makeWrapperPhases(()=>tick);
  stall.mark('spawnCall'); stall.ackComplete(); stall.ackValidated(2);
  tick=300; stall.mark('nodeClose');
  tick=807; stall.mark('eligible'); // The no-input control can reach finish after close.
  assert.equal(stall.report().elapsedMs.eligible,600);
  assert.equal(stall.report().elapsedMs.stdinEnd,null);
  assert.equal(stall.report().ackStatus,2);
  assert.equal(makeWrapperPhases(()=>0).report().elapsedMs.nodeClose,null);
  const exit={event:'exit',args:0};
  const trace=[{event:'catalog'},{wrapperPhases:expected},exit].map(JSON.stringify).join('\n');
  assert.deepEqual(readWrapperTrace(trace,true),{events:[{event:'catalog'},exit],wrapperPhases:expected});
  assert.deepEqual(readWrapperTrace(JSON.stringify(exit),false),{events:[exit],wrapperPhases:null});
  assert.throws(()=>readWrapperTrace(trace,false));
  assert.throws(()=>checkWrapperPhaseReport({...expected,payload:'unexpected'}));
  console.log('Inert wrapper phases: common clock, ACK validation boundary, missing markers and separate report passed.');
}

if(process.argv.length===3&&process.argv[2]==='--wrapper-phase-self-test') {
  wrapperPhaseSelfTest();
  process.exit(0);
}

const [scratch, pinnedRoot, nativeExe, checkout] = process.argv.slice(2);
const npmCli=process.env.CHVM_PROOF_NPM_CLI;
const local=process.env.CHVM_PROOF_KNOWN_LOCAL;
assert.equal(process.platform,'win32');
assert.equal(process.arch,'x64');
assert.ok(path.isAbsolute(scratch) && path.isAbsolute(pinnedRoot) && path.isAbsolute(nativeExe));
assert.ok(local && npmCli && path.isAbsolute(npmCli));
assert.match(checkout,/^[a-f0-9]{40}$/);
const req=createRequire(import.meta.url);
const root=process.cwd();
const pinned=path.join(pinnedRoot,'scripts','research','windows-diagnostics-private-package');
const src=path.join(root,'src','cli.ts');
const prodBin=path.join(root,'dist','cli.cjs');
const home=path.join(homedir(),'.chvm');
const store=path.join(local,'chvm-diag-pack-proof-v1');
const cacheName='available.win_x64.json';
const approvedDirs=['installs','logs','profiles','tmp'];
const readFrame=Buffer.from([67,72,1,1,0,0,0,0,0,0]);
const fixtureContent='SYNTHETIC_UPDATE_CONTROL_TEXT_NOT_LOGGED_e89928';
const oldCatalog=[{version:'143.0.7499.0',channel:'Canary',chromium_main_branch_position:1531425}];
const newCatalog=[{version:'144.0.7500.0',channel:'Stable',chromium_main_branch_position:1531500}];
const oldBytes=' '+JSON.stringify(oldCatalog)+'\n';
const newBytes=JSON.stringify(newCatalog,null,2);
const hex=b=>createHash('sha256').update(b).digest('hex');
const fileHash=p=>hex(fs.readFileSync(p));
const sri=b=>'sha512-'+createHash('sha512').update(b).digest('base64');
const nativeBytes=fs.readFileSync(nativeExe);
const helperSource=path.join(pinned,'helper.cpp');
assert.equal(fileHash(helperSource),'97ac28da0402f6229071609ec9fe923f5d42230c39c309deefbc9030ff80dd13');
assert.equal(hex(nativeBytes),'52fa9294516e201e997675d68d8fa13eba0a3399f2a6ec99b23e4bb366ce7f6d',
 'exact same helper as pinned #406; toolchain drift is not admitted');
const git=(args,cwd=root)=>execFileSync('git',args,{cwd,encoding:'utf8',timeout:9000}).trim();
assert.equal(git(['rev-parse','HEAD'],pinnedRoot),'93c7201fddafd047f8ac836b63fc824e5dc5dfb5');
assert.equal(git(['rev-parse','HEAD']),checkout);
assert.equal(git(['hash-object','src/cli.ts']),'28c7f0d700a6b8fef8cfb771bfe6a2a00147bf54');
assert.equal(fs.existsSync(home),false,'never reuse a stock home that already has data');
assert.equal(fs.existsSync(store),false,'never touch a preexisting private proof store');
const originalBytes=fs.readFileSync(src);
const srcOriginal=originalBytes.toString('utf8').replaceAll('\r\n','\n');
const ordinaryBundle=fs.readFileSync(prodBin);
const version=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version;
assert.equal(version,'1.19.1');

function npm(args,cwd) {
  return execFileSync(process.execPath,[npmCli,...args],{
    cwd,encoding:'utf8',timeout:35000,windowsHide:true,
    env:{...process.env,npm_config_offline:'true',npm_config_audit:'false',npm_config_fund:'false',
      npm_config_cache:path.join(scratch,'offline npm cache'),npm_config_ignore_scripts:'true',
      npm_config_registry:'http://127.0.0.1:9'},
  });
}
function pack(label,cwd,allow) {
  const box=path.join(scratch,label+' artifacts');
  fs.mkdirSync(box);
  const [receipt]=JSON.parse(npm(['pack','--offline','--ignore-scripts','--json','--pack-destination',box],cwd));
  const tar=path.join(box,receipt.filename);
  assert.equal(path.dirname(tar),box);
  assert.deepEqual(receipt.files.map(f=>f.path).sort(),allow);
  assert.equal(sri(fs.readFileSync(tar)),receipt.integrity);
  const install=path.join(scratch,label+' offline consumer');
  fs.mkdirSync(install);
  fs.writeFileSync(path.join(install,'package.json'),'{"private":true}\n');
  npm(['install','--offline','--ignore-scripts','--no-audit','--no-fund','--no-package-lock','--no-save',tar],install);
  return {dir:path.join(install,'node_modules','chvm','dist'),integrity:receipt.integrity};
}
const ordinary=pack('ordinary',root,['CHANGELOG.md','LICENSE','README.md','dist/cli.cjs','package.json']);
assert.deepEqual(fs.readFileSync(path.join(ordinary.dir,'cli.cjs')),ordinaryBundle);
assert.deepEqual(fs.readdirSync(ordinary.dir),['cli.cjs']);
assert.equal(fs.existsSync(store),false);

const anchor='registerUpdateCommand(program, async result => {\n  if (result.ok) return;';
const boundary=[
'// Private temporary probe only. Never part of the ordinary build.',
'let windowsProofStart: number | undefined;',
'let warmWriter: { finish: (packet: Buffer) => Promise<"committed" | "stalled" | "unknown"> } | undefined;',
'const windowsProofMode = process.env.CHVM_PRIVATE_UPDATE_NATIVE_MODE;',
'const privateObservedArch = windowsProofMode === "wrong-host" ? "arm64" : process.arch;',
'const windowsProofEnabled = process.platform === "win32" && privateObservedArch === "x64" &&',
'  (windowsProofMode === "joined" || windowsProofMode === "wrong-host" || windowsProofMode === "overlap");',
'if (windowsProofEnabled) program.hook("preAction", (_program, at) => {',
'  if (at.parent !== program || at.name() !== "update") return;',
'  windowsProofStart = performance.now();',
'  if (windowsProofMode === "overlap") {',
'    try { warmWriter = require(require("node:path").join(__dirname, "history-bridge.cjs")).prestart(); } catch { /* Optional fixture */ }',
'  }',
'});',
'async function privateJoinUpdateProof(ok: boolean): Promise<void> {',
'  if (windowsProofStart === undefined) return;',
'  try {',
'    const observed = commandDiagnostic("update", performance.now() - windowsProofStart, ok ? 0 : 1);',
'    if (!observed) return;',
'    const bucket = Math.round(observed.elapsedMs / 100);',
'    const packet = Buffer.from([67,72,1,2,1,ok ? 0 : 1,bucket & 255,bucket >> 8,ok ? 0 : 1,0]);',
'    const nativeBridge = require(require("node:path").join(__dirname, "history-bridge.cjs"));',
'    if (windowsProofMode === "overlap") {',
'      // Diagnostics are best effort. A late/uncertain worker is not retried.',
'      if (warmWriter) await warmWriter.finish(packet);',
'    } else nativeBridge.invoke(packet);',

'  } catch { /* History must not change ordinary output or exit. */ }',
'}',
'registerUpdateCommand(program, async result => {',
'  if (result.ok) { await privateJoinUpdateProof(true); return; }',
].join('\n');
const reportExit='  if (report) await report;\n  // Preserve update\'s explicit failure exit and existing exit-time cleanup.';
assert.equal(srcOriginal.split(anchor).length,2);
assert.equal(srcOriginal.split(reportExit).length,2);
const instrumented=srcOriginal.replace(anchor,boundary).replace(reportExit,
  [
    '  if (windowsProofMode === "overlap") {',
    '    await Promise.all([report, privateJoinUpdateProof(false)]);',
    '  } else {',
    '    if (report) await report;',
    '    await privateJoinUpdateProof(false);',
    '  }',
    '  // Preserve update\'s explicit failure exit and existing exit-time cleanup.',
  ].join('\n'));
const tp=path.join(root,'node_modules','tsup','package.json');
const tsupPkg=JSON.parse(fs.readFileSync(tp,'utf8'));
const privateRoot=path.join(scratch,'private candidate with spaces');
const privateDist=path.join(privateRoot,'dist');
fs.mkdirSync(privateDist,{recursive:true});
try {
  fs.writeFileSync(src,instrumented);
  execFileSync(process.execPath,[path.resolve(path.dirname(tp),tsupPkg.bin.tsup)],{
    cwd:root,encoding:'utf8',timeout:90000,windowsHide:true,
  });
  const candidate=fs.readFileSync(prodBin);
  assert.notEqual(hex(candidate),hex(ordinaryBundle));
  assert.ok(candidate.includes(Buffer.from('CHVM_PRIVATE_UPDATE_NATIVE_MODE')));
  fs.writeFileSync(path.join(privateDist,'cli.cjs'),candidate);
} finally {
  fs.writeFileSync(src,originalBytes);
  assert.deepEqual(fs.readFileSync(src),originalBytes);
  fs.writeFileSync(prodBin,ordinaryBundle);
}
assert.equal(git(['hash-object','src/cli.ts']),'28c7f0d700a6b8fef8cfb771bfe6a2a00147bf54');
assert.deepEqual(fs.readFileSync(prodBin),ordinaryBundle);
assert.deepEqual(fs.readdirSync(privateDist),['cli.cjs']);
const bridgeTemplate=fs.readFileSync(path.join(pinned,'bridge.cjs'),'utf8');
const literal='const IDENTITY = null; /* CHVM_INJECT_EXACT_NATIVE_IDENTITY */';
const processContract='input:bytes, timeout:2400, maxBuffer:256, windowsHide:true, shell:false,';
assert.equal(bridgeTemplate.split(literal).length,2);
assert.equal(bridgeTemplate.split(processContract).length,2);
const identity={sha256:hex(nativeBytes),size:nativeBytes.length,sourceSha256:fileHash(helperSource),
  sourceCommit:'93c7201fddafd047f8ac836b63fc824e5dc5dfb5',signing:'unsigned-private-fixture'};
const bridgeExport='module.exports = Object.freeze({ identity: IDENTITY && Object.freeze(IDENTITY), invoke, supports });';
assert.equal(bridgeTemplate.split(bridgeExport).length,2);
const privateWarmSource=[
  'function prestart() {',
  '  if (!supports(process.platform, process.arch) || Object.hasOwn(process.env, "CHVM_HOME")) return;',
  '  if (!candidate().available) return;', // exact pinned executable authentication, same as invoke
  '  const child = cp.spawn(executable, [], {',
  '    shell:false, detached:false, windowsHide:true, stdio:["pipe","pipe","pipe"],',
  '    env: process.env.SystemRoot ? {SystemRoot:process.env.SystemRoot} : {},',
  '  });',
  '  let closed = false, entered = false, finished = false, invalid = false, data = Buffer.alloc(0);',
  '  const observePhase = globalThis[Symbol.for("chvm.private.windows-wrapper-phases")];',
  '  const end = new Promise(resolve => {',
  '    const timer = setTimeout(() => { invalid = true; child.kill(); }, 2400);',
  '    timer.unref();',
  '    child.on("error", () => { invalid = true; });',
  '    child.stdin.on("error", () => {}); // On closure without a success reply, no acceptance.',
  '    child.stdout.on("data", part => {',
  '      if (part.length > 45 - data.length) { invalid = true; child.kill(); return; }',
  '      data = Buffer.concat([data, part]);',
  '      if (data.length === 45) observePhase?.ackComplete();',
  '    });',
  '    child.stderr.on("data", () => { invalid = true; child.kill(); });',
  '    child.once("close", (status, signal) => {',
  '      closed = true; clearTimeout(timer);',
  '      if (invalid || status !== 0 || signal || data.length !== 45 ||',
  '          data[0] !== 67 || data[1] !== 72 || data[2] !== 1 || data[4] !== 0 ||',
  '          data.subarray(5).some(Boolean)) { resolve("unknown"); return; }',
  '      const code = data[3];',
  '      observePhase?.ackValidated(code);',
  '      resolve(entered && code === 0 ? "committed" : code === 2 ? "stalled" : "unknown");',
  '    });',
  '  });',
  '  return Object.freeze({ finish(packet) {',
  '    observePhase?.mark("eligible");',
  '    if (entered) return Promise.resolve("unknown");',
  '    if (!closed) { entered = true; child.stdin.end(packet); }',
  '    return end;',
  '  } });',
  '}',
  'module.exports = Object.freeze({ identity: IDENTITY && Object.freeze(IDENTITY), invoke, supports, prestart });',
].join('\n');
const bridgeSource=bridgeTemplate.replace(bridgeExport,privateWarmSource).replace(literal,'const IDENTITY = '+JSON.stringify(identity)+';')
 .replace(processContract,processContract+' env: process.env.SystemRoot ? {SystemRoot:process.env.SystemRoot} : {},');
fs.writeFileSync(path.join(privateDist,'history-win-x64.exe'),nativeBytes,{flag:'wx'});
fs.writeFileSync(path.join(privateDist,'history-bridge.cjs'),bridgeSource,{flag:'wx'});
fs.writeFileSync(path.join(privateRoot,'package.json'),JSON.stringify({
  name:'chvm',version,private:true,main:'dist/cli.cjs',bin:{chvm:'./dist/cli.cjs'},files:['dist'],
})+'\n');

const installed=pack('private',privateRoot,
  ['dist/cli.cjs','dist/history-bridge.cjs','dist/history-win-x64.exe','package.json']);
const exactExe=path.join(installed.dir,'history-win-x64.exe');
assert.deepEqual(fs.readFileSync(exactExe),nativeBytes);
assert.equal(fs.readFileSync(path.join(installed.dir,'history-bridge.cjs'),'utf8'),bridgeSource);
assert.deepEqual(fs.readFileSync(path.join(installed.dir,'cli.cjs')),fs.readFileSync(path.join(privateDist,'cli.cjs')));
const readerPath=path.join(installed.dir,'history-bridge.cjs');
const reader=req(readerPath);
assert.deepEqual(reader.identity,identity);
assert.equal(reader.supports('darwin','arm64'),false);
assert.equal(reader.supports('win32','arm64'),false);

function installedRows(expected) {
  const result=reader.invoke(readFrame);
  assert.equal(result.available,true);
  const b=result.reply;
  assert.equal(b[3],0);
  assert.equal(b[4],expected.length);
  assert.deepEqual(b.subarray(5,5+5*expected.length),Buffer.concat(expected.map(x=>Buffer.from(x))));
  assert.ok(!b.subarray(5+5*expected.length).some(Boolean));
}

// Same mock transport boundary as the ordinary contract; otherwise deny I/O.
function preloadFixture() {
  const assert=require('node:assert/strict'), fs=require('node:fs'), {EventEmitter}=require('node:events');
  const trace=(event,args)=>fs.appendFileSync(process.env.PACKED_JOIN_TRACE,JSON.stringify({event,args})+'\n');
  const wrapperPhases=process.env.PACKED_JOIN_WRAPPER_PHASES==='1'?makeWrapperPhases(()=>performance.now()):null;
  if(wrapperPhases)globalThis[Symbol.for('chvm.private.windows-wrapper-phases')]=wrapperPhases;
  const deny=()=>{ trace('unexpected-network'); throw new Error('offline fixture denied network'); };
  require('node:net').Socket.prototype.connect=deny;
  require('node:tls').connect=deny;
  require('node:http').request=deny;
  if (process.env.PACKED_JOIN_ISOLATED==='1') require('node:https').request=deny;
  else require('node:https').request=(url,options,callback)=>{
    if (url.origin+url.pathname!==process.env.PACKED_JOIN_MOCK_SENTRY ||
        url.username || url.password || url.hash || options.method!=='POST') return deny();
    const request=new EventEmitter();
    request.end=body=>{
      const lines=Buffer.from(body).toString('utf8').trimEnd().split('\n');
      assert.equal(lines.length,3);
      const value=JSON.parse(lines[2]);
      assert.equal(JSON.parse(lines[1]).type,'event');
      assert.equal(value.tags.operation,'update');
      assert.equal(value.exception.values[0].value,'chvm command failed');
      assert.ok(!lines[2].includes(process.env.PACKED_JOIN_BROWSER_HOME));
      assert.ok(!lines[2].includes(process.env.PACKED_JOIN_PRIVATE_TEXT));
      trace('mock-report');
      setImmediate(()=>{
        const response=new EventEmitter();
        response.statusCode=200;
        response.resume=()=>setImmediate(()=>{trace('mock-complete');response.emit('end');});
        callback(response);
      });
    };
    return request;
  };
  globalThis.fetch=async (url,options)=>{
    if(url!=='https://raw.githubusercontent.com/amirkabiri/chvm/refs/heads/main/public/manifest/win_x64.json')return deny();
    assert.equal(options.headers.get('Cache-Control'),'no-cache');
    trace('catalog');
    if(process.env.PACKED_JOIN_DELAY) {
      await new Promise(resolve => setTimeout(resolve, Number(process.env.PACKED_JOIN_DELAY)));
      trace('catalog-ready');
    }
    if(process.env.PACKED_JOIN_CASE==='http')return new Response(null,{status:503});
    assert.equal(process.env.PACKED_JOIN_CASE,'refresh');
    return Response.json(JSON.parse(process.env.PACKED_JOIN_NEW_CATALOG));
  };
  const cp=require('node:child_process'), spawn=cp.spawnSync, start=cp.spawn;
  cp.spawn=function(file,args,options) {
    assert.equal(file,process.env.PACKED_JOIN_EXE);
    assert.deepEqual(args,[]);
    assert.equal(options.shell,false);
    assert.equal(options.detached,false);
    assert.equal(options.windowsHide,true);
    assert.deepEqual(options.stdio,['pipe','pipe','pipe']);
    assert.ok(Object.keys(options.env).every(x=>x==='SystemRoot'));
    wrapperPhases?.mark('spawnCall');
    const began=performance.now();
    const child=start(file,args,options);
    if(wrapperPhases) {
      child.once('spawn',()=>wrapperPhases.mark('nodeSpawn'));
      child.stdin.once('finish',()=>wrapperPhases.mark('stdinFinish'));
      child.once('exit',()=>wrapperPhases.mark('nodeExit'));
    }
    let sentAt;
    const lost=process.env.PACKED_JOIN_LOSE_ACK==='1';
    let hidden=Buffer.alloc(0);
    if (lost) {
      // Keep the exact worker and actual commit; hide only stdout from the bridge.
      const emit=child.stdout.emit;
      child.stdout.emit=function(event,...args) {
        if (event!=='data') return emit.call(this,event,...args);
        assert.ok(Buffer.isBuffer(args[0]) && hidden.length+args[0].length<=45);
        hidden=Buffer.concat([hidden,args[0]]);
        return true;
      };
    }
    assert.ok(Number.isSafeInteger(child.pid) && child.pid>0);
    trace('async-spawn');
    const write=child.stdin.end;
    child.stdin.end=function(packet,...rest) {
      assert.equal(packet.length,10);
      assert.deepEqual([...packet.subarray(0,5)],[67,72,1,2,1]);
      assert.equal(packet[9],0);
      sentAt=performance.now();
      trace('async-input',[...packet.subarray(4,9)]);
      wrapperPhases?.mark('stdinEnd');
      return write.call(this,packet,...rest);
    };
    let head=Buffer.alloc(0);
    child.stdout.on('data', bytes=>{ if(head.length<4)head=Buffer.concat([head,bytes.subarray(0,4-head.length)]); });
    child.once('close',(status,signal)=>{
      const finished=performance.now();
      wrapperPhases?.mark('nodeClose');
      const code=head[3];
      assert.equal(status,0);
      assert.equal(signal,null);
      if (lost) {
        assert.deepEqual(hidden,Buffer.from([67,72,1,0,0,...Array(40).fill(0)]));
        assert.equal(head.length,0);
        trace('async-ack-suppressed',hidden.length);
      } else assert.ok(code===0 || code===2);
      assert.throws(()=>process.kill(child.pid,0),error=>error.code==='ESRCH');
      trace('async-reaped',lost?'ack-unobserved':code);
      if(process.env.PACKED_JOIN_MEASURE==='1') {
        trace('async-lifetime-ms',finished-began);
        if(sentAt!==undefined)trace('async-post-input-ms',finished-sentAt);
      }
    });
    return child;
  };
  cp.spawnSync=function(file,args,options) {
    assert.equal(file,process.env.PACKED_JOIN_EXE);
    assert.deepEqual(args,[]);
    assert.equal(options.shell,false);
    assert.equal(options.windowsHide,true);
    assert.equal(options.timeout,2400);
    assert.ok(Object.keys(options.env).every(x=>x==='SystemRoot'));
    const part=options.input;
    assert.equal(part.length,10);
    assert.deepEqual([...part.subarray(0,5)],[67,72,1,2,1]);
    assert.equal(part[9],0);
    assert.ok(part.readUInt16LE(6)<=3000);
    const row=[...part.subarray(4,9)];
    trace('native-start',row);
    const result=spawn(file,args,options);
    assert.ifError(result.error);
    assert.equal(result.status,0);
    assert.equal(result.signal,null);
    assert.equal(result.stdout[3],0);
    assert.equal(result.stdout.length,45);
    assert.equal(result.stderr.length,0);
    assert.ok(Number.isSafeInteger(result.pid) && result.pid>0);
    // The observed process is our exact child, not a background worker.
    assert.throws(()=>process.kill(result.pid,0),error=>error.code==='ESRCH');
    trace('native-reaped');
    return result;
  };
  process.once('exit',code=>{
    if(!wrapperPhases){trace('exit',code);return;}
    // Multiplex only at CLI exit using the existing sink and existing one write.
    // The parent removes this standalone envelope before checking ordinary trace/output.
    fs.appendFileSync(process.env.PACKED_JOIN_TRACE,
      JSON.stringify({wrapperPhases:wrapperPhases.report()})+'\n'+JSON.stringify({event:'exit',args:code})+'\n');
  });
  require('node:module').syncBuiltinESMExports();
}
const mocks=path.join(scratch,'isolation preload.cjs');
fs.writeFileSync(mocks,'const makeWrapperPhases=('+makeWrapperPhases.toString()+');\n('+preloadFixture.toString()+')();\n');
const dsn=[...new Set(ordinaryBundle.toString('utf8').match(
  /https:\/\/[a-f0-9]{32}@o\d+\.ingest\.[a-z]+\.sentry\.io\/\d+/g))];
assert.equal(dsn.length,1);
const url=new URL(dsn[0]);
const envelope=new URL('/api'+url.pathname+'/envelope/',url.origin).href;
let serial=0;
function run(artifact, mode, outcome, {
  browserHome=home, delay=0, cached=false, measure=false, isolated=false, loseAck=false, openRefusal=false,
  phase=false,
}={}) {
  assert.ok(!phase || (mode==='overlap' && outcome==='refresh' && !loseAck && !openRefusal));
  assert.ok(!loseAck || (isolated && mode==='overlap' && !openRefusal));
  assert.ok(!openRefusal || isolated);
  const cache=path.join(browserHome,cacheName);
  fs.writeFileSync(cache,oldBytes);
  const trace=path.join(scratch,'control-'+String(serial++)+'.jsonl');
  const env={...process.env};
  for(const key of Object.keys(env))if(/^(node_options|force_color|no_color|https?_proxy|all_proxy|no_proxy|chvm_)/i.test(key))delete env[key];
  if (browserHome!==home) env.CHVM_HOME=browserHome;
  const before=performance.now();
  const command=openRefusal?['open','70','--provider','unsupported-fixture-provider']:
    ['update',...(cached?[]:['--force'])];
  const child=spawnSync(process.execPath,['--require',mocks,path.join(artifact.dir,'cli.cjs'),...command],{
    cwd:browserHome,encoding:'utf8',timeout:10000,windowsHide:true,shell:false,
    env:{...env,CHVM_ERROR_REPORTING:isolated?'0':'1',CHVM_DISABLE_UPDATE_CHECK:'1',
       CHVM_PRIVATE_UPDATE_NATIVE_MODE:mode,CI:'true',NO_PROXY:'*',TERM:'xterm-256color',NO_COLOR:'1',
       PACKED_JOIN_TRACE:trace,PACKED_JOIN_MOCK_SENTRY:envelope,PACKED_JOIN_EXE:exactExe,
       PACKED_JOIN_BROWSER_HOME:browserHome,PACKED_JOIN_CASE:outcome,PACKED_JOIN_NEW_CATALOG:JSON.stringify(newCatalog),
       PACKED_JOIN_PRIVATE_TEXT:fixtureContent,PACKED_JOIN_DELAY: delay ? String(delay):'',PACKED_JOIN_MEASURE:measure?'1':'0',
       PACKED_JOIN_ISOLATED:isolated?'1':'0',PACKED_JOIN_LOSE_ACK:loseAck?'1':'0',
       PACKED_JOIN_WRAPPER_PHASES:phase?'1':'0'},
  });
  const timing=performance.now()-before;
  assert.ifError(child.error);
  assert.equal(child.signal,null);
  assert.equal(child.status,openRefusal||outcome==='http'?1:0);
  assert.equal(fs.readFileSync(cache,'utf8'),openRefusal||outcome==='http'||cached?oldBytes:newBytes);
  const {events,wrapperPhases}=readWrapperTrace(fs.readFileSync(trace,'utf8'),phase);
  assert.equal(events.at(-1).event,'exit');
  assert.equal(events.at(-1).args,child.status);
  return {status:child.status,out:child.stdout,err:child.stderr,events,timing,wrapperPhases};
}
function effect(value) {return {status:value.status,out:value.out,err:value.err};}
function order(value,expected) {assert.deepEqual(value.events.map(x=>x.event),expected);}
function removeHome(label) {
  const m=fs.lstatSync(label);
  assert.ok(m.isDirectory()&&!m.isSymbolicLink());
  const entries=fs.readdirSync(label).sort();
  assert.deepEqual(entries,[cacheName,...approvedDirs].sort());
  for(const d of approvedDirs){
    const p=path.join(label,d), entry=fs.lstatSync(p);
    assert.ok(entry.isDirectory()&&!entry.isSymbolicLink());
    assert.deepEqual(fs.readdirSync(p),[]);
    fs.rmdirSync(p);
  }
  const cache=path.join(label,cacheName), info=fs.lstatSync(cache);
  assert.ok(info.isFile()&&info.nlink===1);
  fs.unlinkSync(cache);
  fs.rmdirSync(label);
}
function removeStore() {
  if(!fs.existsSync(store))return;
  const d=fs.lstatSync(store);
  assert.ok(d.isDirectory()&&!d.isSymbolicLink());
  assert.equal(path.relative(local,fs.realpathSync.native(store)).toLowerCase(),'chvm-diag-pack-proof-v1');
  const children=fs.readdirSync(store).sort();
  assert.deepEqual(children,['lock','slot-a','slot-b']);
  for(const file of children) {
    const target=path.join(store,file),info=fs.lstatSync(target);
    assert.ok(info.isFile()&&!info.isSymbolicLink()&&info.nlink===1&&info.size<=92);
    const raw=fs.readFileSync(target);
    assert.ok(!raw.includes(Buffer.from(home))&&!raw.includes(Buffer.from(nativeExe))&&
       !raw.includes(Buffer.from(fixtureContent))&&!raw.includes(Buffer.from('HTTP 503')));
    fs.unlinkSync(target);
  }
  fs.rmdirSync(store);
}

fs.mkdirSync(home);
const custom=path.join(scratch,'unqualified alternate profile');
let customCreated=false;
try {
  const referenceOK=run(ordinary,'joined','refresh');
  const referenceFail=run(ordinary,'joined','http');
  order(referenceOK,['catalog','exit']);
  order(referenceFail,['catalog','mock-report','mock-complete','exit']);
  assert.match(referenceOK.err,/Updated!/);
  assert.match(referenceFail.err,/Error: HTTP 503/);
  for(const mode of ['omit','wrong-host']){
    const off=run(installed,mode,'http');
    assert.deepEqual(effect(off),effect(referenceFail));
    order(off,['catalog','mock-report','mock-complete','exit']);
    assert.equal(fs.existsSync(store),false);
  }
  fs.mkdirSync(custom);
  customCreated=true;
  const customFail=run(installed,'joined','http',{browserHome:custom});
  assert.deepEqual(effect(customFail),effect(referenceFail));
  order(customFail,['catalog','mock-report','mock-complete','exit']);
  assert.equal(fs.existsSync(store),false);

  const wrong=Buffer.from(nativeBytes);
  wrong[wrong.length-1]^=1;
  fs.writeFileSync(exactExe,wrong);
  const refused=run(installed,'joined','http');
  assert.deepEqual(effect(refused),effect(referenceFail));
  order(refused,['catalog','mock-report','mock-complete','exit']);
  assert.equal(fs.existsSync(store),false);
  fs.writeFileSync(exactExe,nativeBytes);
  assert.equal(fileHash(exactExe),identity.sha256);
  const positive=run(installed,'joined','refresh');
  assert.deepEqual(effect(positive),effect(referenceOK));
  order(positive,['catalog','native-start','native-reaped','exit']);
  const good=positive.events[1].args;
  assert.deepEqual([good[0],good[1],good[4]],[1,0,0]);
  installedRows([good]);
  const negative=run(installed,'joined','http');
  assert.deepEqual(effect(negative),effect(referenceFail));
  order(negative,['catalog','mock-report','mock-complete','native-start','native-reaped','exit']);
  const bad=negative.events[3].args;
  assert.deepEqual([bad[0],bad[1],bad[4]],[1,1,1]);
  installedRows([good,bad]);

  // The delay models actual command work available for overlap. We do not
  // infer latency on live networks or compare it to the #465 budget.
  const rows=[good,bad];
  let phasePositive;
  for(const outcome of ['refresh','http']) {
    const ordinary=run(installed,'omit',outcome,{delay:100});
    const overlapped=run(installed,'overlap',outcome,{delay:100,phase:outcome==='refresh'});
    if(outcome==='refresh')phasePositive=overlapped.wrapperPhases;
    assert.deepEqual(effect(overlapped),effect(ordinary));
    const labels=overlapped.events.map(x=>x.event);
    const index=name=>labels.indexOf(name);
    assert.deepEqual(labels.slice(0,3),['async-spawn','catalog','catalog-ready']);
    assert.equal(labels.filter(x=>x==='async-input').length,1);
    assert.equal(labels.filter(x=>x==='async-reaped').length,1);
    assert.ok(index('async-input')>index('catalog-ready')&&index('async-reaped')>index('async-input'));
    assert.ok(index('async-reaped')<index('exit'));
    assert.equal(index('native-start'),-1);
    if(outcome==='http') {
      assert.equal(labels.filter(x=>x==='mock-report').length,1);
      assert.equal(labels.filter(x=>x==='mock-complete').length,1);
      assert.ok(index('mock-complete')<index('exit'));
    }
    const row=overlapped.events[index('async-input')].args;
    const failure=outcome==='http'?1:0;
    assert.deepEqual([row[0],row[1],row[4]],[1,failure,failure]);
    assert.equal(overlapped.events[index('async-reaped')].args,0);
    rows.push(row);
    installedRows(rows);
  }
  const originalSlots=['slot-a','slot-b'].map(file=>fs.readFileSync(path.join(store,file)));
  const late=run(installed,'overlap','refresh',{delay:700,phase:true});
  assert.deepEqual(effect(late),effect(referenceOK));
  order(late,['async-spawn','catalog','async-reaped','catalog-ready','exit']);
  assert.equal(late.events[2].args,2); // nothing handed off; stale worker is not retried
  installedRows(rows);
  assert.deepEqual(['slot-a','slot-b'].map(file=>fs.readFileSync(path.join(store,file))),originalSlots);
  console.log('Windows prestart: success and handled HTTP failure overlapped native startup; one exact row each, reaped before exit, same output and status. Late completion reaped the unused stalled worker, made no retry and changed neither slot.');


  const lanes={
    fastCache:{outcome:'refresh',cached:true,delay:0},
    refresh100:{outcome:'refresh',cached:false,delay:100},
    failure100:{outcome:'http',cached:false,delay:100},
  };
  while(rows.length<8) {
    const warm=run(installed,'joined','refresh');
    order(warm,['catalog','native-start','native-reaped','exit']);
    rows.push(warm.events[1].args);
    installedRows(rows);
  }
  const samples={fastCache:[],refresh100:[],failure100:[]};
  const refreshWrapperPhases=[];
  const pairs=32;
  const slotBytes=()=>['slot-a','slot-b'].map(file=>fs.readFileSync(path.join(store,file)));
  for(let i=0;i<pairs;i++) {
    const entries=Object.entries(lanes);
    if(i%2)entries.reverse();
    for(const [lane,contract] of entries) {
      let off,on,status,submitted,workerMs,postInputMs;
      const options={cached:contract.cached,delay:contract.delay,measure:true};
      const expectedPrimary=contract.cached?['exit']:
        ['catalog','catalog-ready',...(contract.outcome==='http'?['mock-report','mock-complete']:[]),'exit'];
      function control() {
        const saved=slotBytes();
        off=run(installed,'omit',contract.outcome,options);
        order(off,expectedPrimary);
        assert.deepEqual(slotBytes(),saved,'off: both slot bytes unchanged');
      }
      function candidate() {
        const saved=slotBytes();
        on=run(installed,'overlap',contract.outcome,{...options,phase:lane==='refresh100'});
        const events=on.events;
        const labels=events.map(event=>event.event);
        assert.equal(labels[0],'async-spawn');
        assert.equal(labels.filter(label=>label==='async-spawn').length,1);
        assert.equal(labels.filter(label=>label==='async-reaped').length,1);
        assert.equal(labels.filter(label=>label==='async-lifetime-ms').length,1);
        assert.deepEqual(labels.filter(label=>!label.startsWith('async-')),expectedPrimary);
        assert.ok(labels.indexOf('async-reaped')<labels.indexOf('exit'));
        const worker=events.find(event=>event.event==='async-reaped');
        const handoffs=events.filter(event=>event.event==='async-input');
        assert.ok(handoffs.length<=1,'one or no handoff per real command');
        submitted=handoffs.length===1;
        status=worker.args===0?'accepted':'stalled';
        assert.ok(worker.args===0||worker.args===2,'no unclassified worker result');
        workerMs=events.find(event=>event.event==='async-lifetime-ms').args;
        postInputMs=events.find(event=>event.event==='async-post-input-ms')?.args??null;
        assert.equal(postInputMs!==null,submitted);
        assert.ok(Number.isFinite(workerMs)&&workerMs>0);
        if(submitted)assert.ok(postInputMs>0&&postInputMs<=workerMs);
        if(status==='accepted') {
          assert.ok(submitted,'native success accompanied an actual frame');
          const row=handoffs[0].args;
          const failure=contract.outcome==='http'?1:0;
          assert.deepEqual([row[0],row[1],row[4]],[1,failure,failure]);
          rows.push(row); rows.shift();
        } else {
          assert.deepEqual(slotBytes(),saved,'explicit native stall must never mutate a slot');
        }
        installedRows(rows);
      }
      if(i%2) { candidate();control(); } else { control();candidate(); }
      assert.deepEqual(effect(on),effect(off),'unchanged installed stdout/stderr/exit status');
      samples[lane].push({off:off.timing,on:on.timing,delta:on.timing-off.timing,workerMs,postInputMs,
        status,submitted});
      if(lane==='refresh100')refreshWrapperPhases.push({sequence:i+1,...on.wrapperPhases});
    }
  }
  const rank=(rows,key,fraction)=>rows.map(row=>row[key]).sort((left,right)=>left-right)[Math.ceil(rows.length*fraction)-1];
  const stats=(rows,key)=>rows.length?Object.fromEntries([[0.5,'median'],[0.95,'p95'],[1,'max']].map(
    ([q,label])=>[label,Number(rank(rows,key,q).toFixed(2))])):null;
  const thresholds={deltaP95Ms:100,deltaMaxMs:250,comparatorWorkerP95Ms:100,postInputP95Ms:100,expectedDrops:0};
  const report=Object.fromEntries(Object.entries(samples).map(([lane,measurements])=>{
    assert.equal(measurements.length,pairs);
    const dropped=measurements.filter(row=>row.status==='stalled');
    const submitted=measurements.filter(row=>row.submitted);
    const wallBudgetMet=rank(measurements,'delta',0.95)<=thresholds.deltaP95Ms&&
      rank(measurements,'delta',1)<=thresholds.deltaMaxMs;
    const originalWorkerBudgetMet=rank(measurements,'workerMs',0.95)<=thresholds.comparatorWorkerP95Ms;
    const postInputBudgetMet=submitted.length>0&&rank(submitted,'postInputMs',0.95)<=thresholds.postInputP95Ms;
    return [lane,{
      pairs:measurements.length,accepted:measurements.length-dropped.length,
      dropped:dropped.length,droppedWithoutHandoff:dropped.filter(row=>!row.submitted).length,
      droppedAfterHandoffAttempt:dropped.filter(row=>row.submitted).length,
      dropFraction:dropped.length/measurements.length,wallBudgetMet,originalWorkerBudgetMet,postInputBudgetMet,
      off:stats(measurements,'off'),on:stats(measurements,'on'),delta:stats(measurements,'delta'),
      workerMs:stats(measurements,'workerMs'),postInputMs:stats(submitted,'postInputMs'),
    }];
  }));
  console.log('Windows prestart paired timing and drop results (milliseconds): '+JSON.stringify({thresholds,lanes:report}));
  console.log('Windows wrapper phases, elapsed ms from spawn call; null means not observed: '+JSON.stringify({
    positive:phasePositive,noInput:late.wrapperPhases,refresh100:refreshWrapperPhases}));
  // Run after the performance sample so these extra rows do not become benchmark warm-up.
  // Unlike the other lanes, reporting is off and even the in-memory Sentry route refuses.
  const generation=()=>slotBytes().reduce((high, bytes)=>{
    const n=bytes.readBigUInt64LE(8); // fully populated ring from benchmark setup
    return n>high?n:high;
  },0n);
  for (const outcome of ['refresh','http']) {
    const opts={delay:40,isolated:true};
    const prior=generation();
    const baseline=run(ordinary,'omit',outcome,opts);
    order(baseline,['catalog','catalog-ready','exit']);
    assert.equal(generation(),prior);
    const lost=run(installed,'overlap',outcome,{...opts,loseAck:true});
    assert.deepEqual(effect(lost),effect(baseline));
    order(lost,['async-spawn','catalog','catalog-ready','async-input','async-ack-suppressed','async-reaped','exit']);
    assert.equal(lost.events[4].args,45);
    assert.equal(lost.events[5].args,'ack-unobserved');
    const row=lost.events[3].args;
    const failure=outcome==='http'?1:0;
    assert.deepEqual([row[0],row[1],row[4]],[1,failure,failure]);
    rows.push(row); rows.shift();
    installedRows(rows); // exact full ring: no drop or duplicate despite lost ACK
    assert.equal(generation(),prior+1n);
  }
  const openOptions={isolated:true,openRefusal:true};
  const untouched=slotBytes();
  const plainOpen=run(ordinary,'omit','http',openOptions);
  const candidateOpen=run(installed,'overlap','http',openOptions);
  assert.deepEqual(effect(candidateOpen),effect(plainOpen));
  assert.match(candidateOpen.err,/Unsupported launch provider/);
  order(plainOpen,['exit']);
  order(candidateOpen,['exit']); // open has no wrapper and declines before any launch
  assert.deepEqual(slotBytes(),untouched);
  console.log('Packaged update: valid worker ACK hidden from the bridge; exact one handoff and one record in success and HTTP 503, original outcomes unchanged. Unsupported open launched nothing.');

  // The #465 spawn-to-reap comparator includes time spent waiting for input.
  // Report it, but gate this overlapped design on added wall, input-to-reap and drops.
  for (const [name,lane] of Object.entries(report)) {
    assert.ok(lane.wallBudgetMet,`${name}: added CLI wall time exceeded the p95 or maximum limit`);
    assert.ok(lane.postInputBudgetMet,`${name}: input-to-reap p95 exceeded the limit or no input was submitted`);
    assert.equal(lane.dropped,thresholds.expectedDrops,`${name}: expected no dropped diagnostic rows`);
  }

  console.log('Packaged actual update: refresh returned 0, HTTP failure reported to offline mock then exited 1; joined helper reaped before each exit. Exact two normalized rows; ordinary output/route and omission, host, custom-home and changed-image refusals preserved.');
  console.log('Single fixture command samples ms, not a latency claim: refresh ordinary/joined '+
    referenceOK.timing.toFixed(2)+'/'+positive.timing.toFixed(2)+
    ', HTTP ordinary/joined '+referenceFail.timing.toFixed(2)+'/'+negative.timing.toFixed(2));
  console.log('Private candidate tar '+installed.integrity+'; ordinary '+ordinary.integrity+
    '; exact reused native image '+identity.sha256);
} finally {
  removeStore();
  if(customCreated)removeHome(custom);
  removeHome(home);
}
assert.equal(fs.existsSync(store),false);
assert.equal(fs.existsSync(home),false);
