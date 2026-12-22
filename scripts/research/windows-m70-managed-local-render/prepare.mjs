import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const [work, reviewed, native, binding, transport, egress, slot] = process.argv.slice(2);
assert.ok(work&&reviewed&&native&&binding&&transport&&egress&&slot&&process.argv.length===9);
const exact = (path, expected) => assert.equal(execFileSync('git.exe',['rev-parse','HEAD'],{cwd:path,encoding:'utf8'}).trim(),expected);
exact(binding,'3944980e287b291c3b1313a374269406b54c7579');
exact(transport,'1e733a110abae5f899bc04c19232ee8a4225a1a4');
exact(egress,'2ecad0d36886f1bb5d1b1875d93ab5626a667efb');
const stock = '7d9f371aca53f5362746a8a58e91b331acbed375';
assert.equal(execFileSync('git.exe',['rev-parse',stock],{encoding:'utf8'}).trim(),stock);
const here = name => fileURLToPath(new URL('./'+name,import.meta.url));
const files='scripts/research/windows-m70-private-transport';
const get=(repo,path)=>execFileSync('git.exe',['show','HEAD:'+path],{cwd:repo,encoding:'utf8'});
const swap=(text,a,b)=>{assert.equal(text.split(a).length,2,'reviewed context drift');return text.replace(a,()=>b)};
let base=get(transport,files+'/prepare.mjs');
base=swap(base,"17279654845d5074ad33d7c293cdc6bc9d1ba33e",stock);
for(const name of ['bridge.ts','protocol.cpp']) writeFileSync(join(slot,name),get(transport,files+'/'+name));
const prepare=join(slot,'prepare-old.mjs');
writeFileSync(prepare,base);
execFileSync(process.execPath,[prepare,work,reviewed,native,slot],{stdio:'inherit'});
const opener=join(work,'src/commands/open.ts');
const source=readFileSync(opener,'utf8');
writeFileSync(opener,swap(source,
  "      throw new Error('Private Windows M70 validation completed. Browser launch is intentionally withheld.');","      return;"));
const bridgeFile=join(work,'src/lib/windows-private-validation.ts');
let bridge=readFileSync(bridgeFile,'utf8');
bridge=swap(bridge,"['pipe','pipe','ignore']","['pipe','pipe','inherit']");
bridge=swap(bridge,"env: { SystemRoot: windows, WINDIR: windows, CHVM_PRIVATE_VALIDATION_HOME: home },",
  "env: { SystemRoot: windows, WINDIR: windows, USERPROFILE: process.env.USERPROFILE, CHVM_PRIVATE_VALIDATION_HOME: home, CHVM_M70_PORT: process.env.CHVM_M70_PORT, CHVM_M70_LEASE: process.env.CHVM_M70_LEASE },");
bridge=swap(bridge,"const endToEndBoundMs = 4_500;","const endToEndBoundMs = 16_000;");
bridge=swap(bridge,"if (bytes > 110) return abort();","if (bytes > 180) return abort();");
bridge=swap(bridge,"join(__dirname,'m70-native.exe')","join(__dirname,'m70-guardian.exe')");
bridge=swap(bridge,
"        if (state === 'ready' && line === 'READY ' + nonce) {\n          state = 'closing';\n          child.stdin.write('CLOSE ' + nonce + '\\n', error => error ? abort() : child.stdin.end());",
"        const ready = /^READY ([a-f0-9]{32}) ([1-9][0-9]{0,9}) (isolated-m70-[a-f0-9]{32})$/.exec(line);\n        if (state === 'ready' && ready?.[1] === nonce) {\n          state = 'closing';\n          process.stdout.write('PRIVATE_M70_READY ' + ready[2] + ' ' + ready[3] + '\\n');\n          process.stdin.once('data', chunk => {\n            process.stdin.pause();\n            if (String(chunk) !== 'finish\\n') return abort();\n            child.stdin.write('CLOSE ' + nonce + '\\n', error => error ? abort() : child.stdin.end());\n          });\n          process.stdin.resume();");
bridge=swap(bridge,"      clearTimeout(deadline);","      process.stdin.pause();\n      clearTimeout(deadline);");
writeFileSync(bridgeFile,bridge);

const nativeCore=get(native,'scripts/research/windows-m70-native-admission/probe.cpp').split('static OwnedLocal* descriptor_output')[0];
assert.ok(nativeCore.endsWith('}\n\n'));
const observer=get(binding,'scripts/research/windows-held-image-identity/observer.cpp');
const cng=observer.slice(observer.indexOf('struct Algorithm'),observer.indexOf('static bool known_sha'));
assert.ok(cng.includes('static std::wstring hash(HANDLE image)'));
const addon=readFileSync(here('bound-transport.cpp'),'utf8');
const generated=(nativeCore+cng+addon)
 .replace('#include <windows.h>','#include <winsock2.h>\n#include <windows.h>')
 .replace('#include <cstdint>','#include <cstdint>\n#include <initguid.h>\n#include <fwpmu.h>\n#include <rpc.h>\n#include <algorithm>')
 .replace(/^static (?!constexpr)/gm,'[[maybe_unused]] static ');
writeFileSync(join(slot,'managed.cpp'),generated,{flag:'wx'});
const policy=get(egress,'scripts/research/windows-m70-local-egress/canary.cpp');
const patch=readFileSync(here('lease-extension.cpp'),'utf8');
const extended=swap(policy,'  wfp(FwpmNetEventUnsubscribe0(engine.value,listening.value),"detach the owned temporary subscription");',
  patch + '\n'+'  wfp(FwpmNetEventUnsubscribe0(engine.value,listening.value),"detach the owned temporary subscription");');
writeFileSync(join(slot,'lease.cpp'),extended,{flag:'wx'});
writeFileSync(join(slot,'check-renderer-token.ps1'),get(reviewed,'scripts/windows-historical/preview-open/check-renderer-token.ps1'),{flag:'wx'});
console.log('Private managed source composed from exact immutable transport, full runtime, Win32 image binding and WFP proof.');
