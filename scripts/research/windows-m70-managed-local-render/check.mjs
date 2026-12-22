// One private, normal CLI launch; no argv relay to Chromium.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import http from 'node:http';
import { promisify } from 'node:util';
const file = promisify(execFile);
assert.equal(process.platform,'win32'); assert.equal(process.arch,'x64');assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.GITHUB_REPOSITORY,'amirkabiri/chvm');
const home=process.env.CHVM_HOME;
const root=dirname(home);
const slot=process.env.CHVM_M70_RENDER_SLOT;
const app=join(home,'installs','70.0.3538.0');
const browser=join(app,'chrome.exe');
const cli=join(root,'offline consumer','node_modules','chvm','dist','cli.cjs');
const powershell='C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const version='70.0.3538.0';
const title='Private managed Chromium exact fixture';
const ua=/(?:^|\s)Chrome\/70\.0\.3538\.0(?:\s|$)/;
let gets=0,posts=0,port=0;
let resolvePage,rejectPage;
const proof = new Promise((resolve,reject)=>{resolvePage=resolve;rejectPage=reject});
void proof.catch(()=>{});
const content = '<!doctype html><meta charset="utf-8"><title>'+title+'</title>'+
  '<style nonce="owned-fixture">#proof {display:block;width:97px}</style>'+
  '<div id="proof">Owned Chromium fixture</div><script nonce="owned-fixture">'+
  'var r=new XMLHttpRequest();r.open("POST","/proof");r.send(JSON.stringify({width:document.getElementById("proof").getBoundingClientRect().width}));</script>';
const listener=http.createServer((req,res)=>{
  if(req.socket.remoteAddress!=='127.0.0.1' || req.headers.host!=='127.0.0.1:'+port ||
     !ua.test(req.headers['user-agent']??'')){res.writeHead(404).end();return;}
  if(req.method==='GET' && req.url==='/fixture' && ++gets===1){
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
      'Content-Security-Policy':"default-src 'none'; style-src 'nonce-owned-fixture'; script-src 'nonce-owned-fixture'; connect-src 'self'"}).end(content);return;
  }
  if(req.method==='POST' && req.url==='/proof' && ++posts===1){
    let data='';
    req.setEncoding('utf8');
    req.on('data',chunk=>{data+=chunk;if(data.length>128)req.destroy()});
    req.on('end',()=>{res.writeHead(204).end();try{assert.deepEqual(JSON.parse(data),{width:97});resolvePage();}catch(error){rejectPage(error);}});
    return;
  }
  res.writeHead(404).end();
});
function stage(p,pattern,timeout,description){
  return new Promise((accept,reject)=>{
    let output='', errors='';
    const timer=setTimeout(()=>fail(new Error(description+' timed out: '+errors)),timeout);
    const cleanup=()=>{clearTimeout(timer);p.stdout.off('data',out);p.off('exit',ended)};
    const fail=e=>{cleanup();reject(e)};
    const ended=()=>fail(new Error(description+' ended early: '+errors));
    const out=chunk=>{
      output+=chunk.toString('utf8');
      if(output.length>4096)return fail(new Error(description+' exceeded fixture output bound'));
      const matched=pattern.exec(output);if(matched){cleanup();accept(matched);}
    };
    p.stderr.on('data',chunk=>{errors=(errors+chunk.toString('utf8')).slice(-1200);});
    p.stdout.on('data',out);p.once('exit',ended);p.once('error',fail);
  });
}
const timeout=(promise,ms,label) => {
  let timer;
  return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label)),ms)})])
    .finally(()=>clearTimeout(timer));
};

const env={...process.env,CHVM_DISABLE_UPDATE_CHECK:'1',CHVM_ERROR_REPORTING:'0',NO_COLOR:'1'};
const installed=(args, extra={})=>file(process.execPath,[cli,...args],{env:{...env,...extra},timeout:4000,windowsHide:true});
const identity=JSON.parse((await installed(['which','587811','--json'])).stdout);
assert.equal(identity.revision,'587811');assert.equal(identity.versionLabel,version);
assert.equal(identity.executablePath.toLowerCase(),browser.toLowerCase());
await assert.rejects(installed(['open','587811'],{CHVM_WINDOWS_HISTORICAL_PREVIEW:'0'}),error=>error.code===1 &&
  /preview is unavailable or not enabled/.test(error.stderr));
await assert.rejects(installed(['open','587811','--disable-cors']),error=>error.code===1 &&
  /must retain normal browser security/.test(error.stderr));
assert.deepEqual(await readdir(join(home,'profiles')),[]);
listener.listen(0,'127.0.0.1');
await once(listener,'listening');
port=listener.address().port;

let lease,managed,leaseDone,managedDone;
try{
  lease=spawn(join(slot,'wfp-local-canary.exe'),[],{windowsHide:true,stdio:['pipe','pipe','pipe'],
    env:{...env,CHVM_M70_BLOCK_APP:app,CHVM_M70_BLOCK_PORT:String(port)}});
  leaseDone=once(lease,'close');void leaseDone.catch(()=>{});
  const leaseInfo=await stage(lease,/^LEASE ((?:[1-9][0-9]*,){8}[1-9][0-9]*)\r?$/m,5000,'exact local-only lease');
  console.log('Exact browser egress scope installed: one 127.0.0.1 fixture port and no IPv6 routes under these images.');
  managed=spawn(process.execPath,[cli,'open','587811'],{stdio:['pipe','pipe','pipe'],windowsHide:true,
    env:{...env,CHVM_M70_PORT:String(port),CHVM_M70_LEASE:leaseInfo[1]}});
  managedDone=once(managed,'close');void managedDone.catch(()=>{});
  const result=await stage(managed,/^PRIVATE_M70_READY ([1-9][0-9]{0,9}) (isolated-m70-[a-f0-9]{32})\r?$/m,
    8000,'bound installed CLI launch');
  const pid=Number(result[1]);
  const profile=join(home,'profiles',result[2]);
  await timeout(proof,6500,'no exact same-launch loopback rendering result');
  const {stdout}=await file(powershell,[
    '-NoProfile','-NonInteractive','-File',join(slot,'check-renderer-token.ps1'),
    '-BrowserPid',String(pid),'-BrowserPath',browser,'-ProfilePath',profile,'-FixtureRoot',root,'-Mode','graphical',
  ],{timeout:6500,windowsHide:true});
  const sandbox=JSON.parse(stdout);
  assert.equal(sandbox.status,'observed-restricted-renderer');assert.equal(sandbox.browserPid,pid);
  assert.ok(sandbox.rendererIntegrityRid<sandbox.browserIntegrityRid);
  assert.ok(sandbox.rendererRestrictedSidCount>sandbox.browserRestrictedSidCount);
  await file(powershell,['-NoProfile','-NonInteractive','-Command',[
    "$ErrorActionPreference='Stop'",
    '$p=Get-Process -ErrorAction Stop -Id ([int]$env:EXPECTED_OWNED_PID)',
    'if ($p.Path -ine $env:EXPECTED_OWNED_FILE -or $p.MainWindowHandle -eq [IntPtr]::Zero -or',
    '  !$p.MainWindowTitle.StartsWith($env:EXPECTED_OWNED_TITLE,[StringComparison]::Ordinal)) {',
    "  throw 'No visible exact managed browser fixture window.'",
    '}',
  ].join('\n')],{timeout:4000,windowsHide:true,
    env:{...env,EXPECTED_OWNED_PID:String(pid),EXPECTED_OWNED_FILE:browser,EXPECTED_OWNED_TITLE:title}});
  assert.equal(gets,1);assert.equal(posts,1);
  managed.stdin.end('finish\n');
  assert.deepEqual(await timeout(managedDone,6000,'owned managed CLI cleanup did not complete'),[0,null]);
  lease.stdin.end('Q');
  assert.deepEqual(await timeout(leaseDone,4000,'owned egress lease cleanup did not complete'),[0,null]);
  await writeFile(join(slot,'managed-proof-success'),'verified exact controlled launch\n',{flag:'wx'});
  console.log('Same managed M70: 97 px local layout, exact image-owned title, restricted renderer on PID, and joined browser/job cleanup. No argv relay.');
} finally {
  // A closed parent pipe fails closed in the helper; Defender exact outbound
  // deny remains active independently until PowerShell confirms all images stopped.
  if(managed?.exitCode===null && managed.signalCode===null){managed.stdin.destroy();try{await timeout(managedDone,16000,'bound child still present')}catch{managed.kill();}}
  if(lease?.exitCode===null && lease.signalCode===null){lease.stdin.destroy();try{await timeout(leaseDone,4000,'bound network lease still present')}catch{lease.kill();}}
  listener.closeAllConnections();listener.close();
}
