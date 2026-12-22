import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

assert.equal(process.platform + '/' + process.arch, 'win32/x64');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.GITHUB_HEAD_REF, 'test/chvm-minimal-terminal-capture');
const [scratch, portableTar, browser, fixture] = process.argv.slice(2);
const temp = resolve(process.env.RUNNER_TEMP);
assert.ok(resolve(scratch).toLowerCase().startsWith(temp.toLowerCase()+'\\chvm-m138-stage-'));
assert.equal((await realpath(scratch)).toLowerCase(),resolve(scratch).toLowerCase());
assert.equal(resolve(portableTar),join(scratch,'xterm-xterm-5.5.0.tgz'));
assert.equal(resolve(fixture),join(scratch,'live-pty.exe'));
assert.equal(browser,join(process.env.ProgramFiles,'Google','Chrome','Application','chrome.exe'));
const hash = (algorithm,b) => createHash(algorithm).update(b).digest('hex');
assert.equal(hash('sha512',await readFile(portableTar)),
  '86a24761a41be4ea6d36e9e7c809e41f233c6828d9d4c1080d342ed6221b6d30ffc68a6cf75341e72ab564afdd0b62436d55ad176df352d97d244d8dab04fcec');
const tar = join(process.env.SystemRoot,'System32','tar.exe');
const archivePaths = execFileSync(tar,['-tzf',portableTar],{encoding:'utf8',maxBuffer:160000,windowsHide:true}).trim().split(/\r?\n/);
function member(name,hex) {
  assert.equal(archivePaths.filter(p=>p===name).length,1);
  const bytes=execFileSync(tar,['-xOf',portableTar,name],{maxBuffer:350000,windowsHide:true});
  assert.equal(hash('sha256',bytes),hex);
  return bytes;
}
const xterm=member('package/lib/xterm.js','1f991ac3b4b283ebf96e60ae23a00a52765dd3a2e46fa6fdda9f1aab032f7495');
const css=member('package/css/xterm.css','ba8e6985669488981ccf40c0cefe3aba80722cb6c92de7ad628b0bd717faf2b6');
const nonce=randomBytes(12).toString('hex');
const viewer=Buffer.from('<!doctype html><meta charset="utf-8"><title>chvm terminal</title><link rel="stylesheet" href="xterm.css"><style>html,body{margin:0;min-height:100%;background:#111821}#term{padding:21px 26px}.xterm{padding:0}</style><div id="term"></div><script src="xterm.js"></script><script src="viewer.js"></script>');
const program=Buffer.from([
  "const terminal = new Terminal({cols:82,rows:20,disableStdin:true,convertEol:true,fontFamily:'Consolas, monospace',fontSize:16,lineHeight:1.16,cursorBlink:false,theme:{background:'#111821',foreground:'#e6eef7',black:'#111821',cyan:'#88edcc',brightCyan:'#9af4ec',green:'#98e49d',brightGreen:'#bbf5a8',blue:'#8ab7fa',brightBlue:'#a5c7ff',yellow:'#f3ce88',brightYellow:'#ffd998',magenta:'#cfb1f8'}});",
  "terminal.open(document.querySelector('#term'));",
  "window.clearBetweenCommands = () => { terminal.reset(); return true; };",
  "window.terminalProbe=() => { const rows=document.querySelector('.xterm-rows'); let buffer=''; for(let i=0;i<terminal.buffer.active.length;i++)buffer+=terminal.buffer.active.getLine(i)?.translateToString(true)+'\\n'; const box=rows?.getBoundingClientRect(); return {buffer,painted:rows?.innerText||'',visible:!!box&&box.width>100&&box.height>100}; };",
  "(async()=>{const result=await fetch('stream',{cache:'no-store'});const reader=result.body.getReader();while(true){const next=await reader.read();if(next.done)break;await new Promise(resolve=>terminal.write(next.value,resolve));}window.streamEnded=true;})().catch(()=>{window.streamFailed=true});",
].join('\n'));
let live,br,ws,base,phase='setup',childExit=null,served=0,streamBytes=0;
const server=createServer((req,res)=>{
  if(req.method!=='GET'||req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==new URL(base).host) {
    res.writeHead(404).end();return;
  }
  const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'"};
  const f={'':['text/html; charset=utf-8',viewer],'xterm.js':['text/javascript',xterm],
      'xterm.css':['text/css',css],'viewer.js':['text/javascript',program]};
  if(!req.url.startsWith('/'+nonce+'/')){res.writeHead(404).end();return;}
  const route=req.url.slice(nonce.length+2);
  if(Object.hasOwn(f,route)) {const [mime,value]=f[route];res.writeHead(200,{...headers,'Content-Type':mime}).end(value);return;}
  if(route!=='stream'||served++!==0){res.writeHead(404).end();return;}
  res.writeHead(200,{...headers,'Content-Type':'application/octet-stream'}); res.flushHeaders();
  live=spawn(fixture,[],{shell:false,stdio:['ignore','pipe','pipe'],windowsHide:true});
  live.stdout.on('data',chunk=>{
    streamBytes+=chunk.length;
    if(streamBytes>65536){live.kill();res.destroy();return;}
    res.write(chunk);
  });
  live.stderr.on('data',()=>{live.kill();res.destroy();});
  live.on('error',()=>{res.destroy();});
  live.on('close',code=>{childExit=code;res.end();});
  res.on('close',()=>{if(!res.writableEnded&&live.exitCode===null)live.kill();});
});
const deny=createServer((req,res)=>res.writeHead(403).end());
const listen=s=>new Promise((ok,bad)=>{s.once('error',bad);s.listen(0,'127.0.0.1',()=>ok(s.address().port));});
const profile=join(scratch,'viewer-profile');
const output=join(temp,'chvm-m138-demo-evidence');
assert.equal((await realpath(output)).toLowerCase(),output.toLowerCase());
async function poll(method,deadline=12000) {
  const stop=Date.now()+deadline;
  let underlying;
  while(Date.now()<stop) {try{const value=await method();if(value)return value;}catch(e){underlying=e;} await sleep(100);}
  throw underlying||new Error('Timeout waiting for isolated viewer evidence.');
}
try {
  const viewerPort=await listen(server);base='http://127.0.0.1:'+viewerPort+'/'+nonce+'/';
  const blocked=await listen(deny);
  br=spawn(browser,[
    '--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking',
    '--disable-quic','--disable-component-update','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1',
    '--user-data-dir='+profile,'--window-size=940,610',
    '--proxy-server=http://127.0.0.1:'+blocked,'--proxy-bypass-list=127.0.0.1',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',base,
  ],{shell:false,stdio:'ignore',windowsHide:true});
  const target=await poll(async()=>{
    assert.equal(br.exitCode,null);
    const [port]=String(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/);
    assert.match(port,/^\d{1,5}$/);
    const reply=await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(1500)});
    const pages=(await reply.json()).filter(x=>x.type==='page'&&x.url===base);
    if(pages.length!==1)return false;
    const endpoint=new URL(pages[0].webSocketDebuggerUrl);
    assert.equal(endpoint.protocol,'ws:'); assert.equal(endpoint.host,'127.0.0.1:'+port);
    return endpoint;
  });
  ws=new WebSocket(target);
  await new Promise((ok,bad)=>{const timeout=setTimeout(()=>bad(new Error('No private CDP handshake.')),2500);
    ws.addEventListener('open',()=>{clearTimeout(timeout);ok();},{once:true});
    ws.addEventListener('error',()=>{clearTimeout(timeout);bad(new Error('Private CDP handshake failed.'));},{once:true});
  });
  let id=0;
  async function cdp(method,params={}) {
    const expected=++id;
    return new Promise((ok,bad)=>{
      const timeout=setTimeout(()=>{ws.removeEventListener('message',onMessage);bad(new Error('CDP response missing.'));},2000);
      function onMessage(e) {
        const message=JSON.parse(e.data);if(message.id!==expected)return;
        clearTimeout(timeout);ws.removeEventListener('message',onMessage);
        if(message.error)bad(new Error('Private CDP operation failed.'));else ok(message.result);
      }
      ws.addEventListener('message',onMessage);
      ws.send(JSON.stringify({id:expected,method,params}));
    });
  }
  async function probe() {
    const v=await cdp('Runtime.evaluate',{expression:'window.terminalProbe?.()',returnByValue:true});
    return v.result.value;
  }
  async function recordPhase(label, isReady, count, deadline) {
    phase=label;
    console.log('Awaiting live terminal phase: '+label);
    await poll(async()=>{ const p=await probe(); return p?.visible&&isReady(p.buffer)&&isReady(p.painted)&&live?.exitCode===null; },deadline);
    for(let n=0;n<count;n++) {
      const p=await probe();
      assert.ok(p?.visible&&isReady(p.buffer)&&isReady(p.painted),'Expected terminal phase ceased before enough live frames.');
      const bytes=Buffer.from((await cdp('Page.captureScreenshot',{format:'jpeg',quality:85,captureBeyondViewport:false})).data,'base64');
      assert.ok(bytes.length>1000&&bytes.length<845000);
      assert.equal(bytes.subarray(0,3).toString('hex'),'ffd8ff');
      await writeFile(join(output,'terminal-'+label+'-'+String(n).padStart(3,'0')+'.jpg'),bytes,{flag:'wx'});
      await sleep(100);
    }
    await writeFile(join(scratch,'gate-'+label+'-end'),'ok',{flag:'wx'});
    console.log('Verified real rendered terminal phase: '+label);
  }
  await poll(async()=>{const p=await probe();return p?.visible&&served===1&&live?.exitCode===null;});
  assert.equal(await poll(async()=>readFile(join(scratch,'shell-owned.ready'),'utf8')),'ready');
  await writeFile(join(scratch,'gate-ls-start'),'ok',{flag:'wx'});
  await recordPhase('ls',t=>t.includes('$ chvm ls')&&t.includes('138.0.7204.185')&&!t.includes('chvm install'),9,16000);
  await recordPhase('install',t=>t.includes('$ chvm install 138')&&!t.includes('* installed'),8,6000);
  await recordPhase('progress',t=>t.includes('$ chvm install 138')&&/(Resolving|Downloading|Extracting|Verifying installation)/.test(t)&&!/[A-Za-z]:[\\/]/.test(t),4,65000);
  phase='clear-between-commands';
  assert.equal(await poll(async()=>readFile(join(scratch,'install-output-done'),'utf8').catch(()=>false),125000),'done');
  const cleared=await cdp('Runtime.evaluate',{expression:'window.clearBetweenCommands?.()',returnByValue:true});
  assert.equal(cleared?.result?.value,true);
  await writeFile(join(scratch,'gate-next-list'),'ok',{flag:'wx'});
  await recordPhase('installed',t=>t.includes('138.0.7204.185')&&t.includes('* installed')&&!t.includes('chvm open')&&!/[A-Za-z]:[\\/]/.test(t),10,85000);
  await recordPhase('open',t=>t.includes('$ chvm open 138')&&t.includes('Opening Chromium 138.0.7204.185')&&!/[A-Za-z]:[\\/]/.test(t),9,85000);
  await poll(async()=>childExit===0,21000);
  assert.equal(served,1); assert.ok(streamBytes>100&&streamBytes<65536);
  console.log('Recorded live terminal frames of chvm ls, plain install 138 with progress, ls with installed marker and open 138.');
} catch(error) {
  const p=await readFile(join(scratch,'shell-preflight.txt'),'utf8').catch(()=>null);
  const safePreflight=p && /^inputRedirected=(?:True|False);outputRedirected=(?:True|False)$/.test(p) ? p : 'missing or invalid';
  const began=await readFile(join(scratch,'install-child-started'),'utf8').catch(()=>null);
  const code=await readFile(join(scratch,'install-child-status'),'utf8').catch(()=>null);
  console.error('Viewer refusal facts: '+JSON.stringify({phase,served,childExit,streamBytes,safePreflight,installChildStarted:began==='yes',installChildStatus:typeof code==='string'&&/^-?\d{1,10}$/.test(code)?code:null}));
  throw error;
} finally {
  ws?.close();
  if(live?.exitCode===null)live.kill();
  if(br?.exitCode===null)br.kill();
  server.closeAllConnections();server.close();
  deny.closeAllConnections();deny.close();
}
