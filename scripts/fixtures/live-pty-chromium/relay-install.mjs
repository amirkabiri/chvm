import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
const [cli, extra] = process.argv.slice(2);
assert.equal(extra, undefined);
assert.equal(process.platform+'/' + process.arch,'win32/x64');
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.GITHUB_REPOSITORY,'amirkabiri/chvm');
assert.equal(process.env.GITHUB_HEAD_REF,'test/chvm-minimal-terminal-capture');
assert.equal(cli,process.env.CHVM_DEMO_CLI);
const child=spawn(process.execPath,[cli,'install','138'],{
  stdio:['ignore','pipe','pipe'],shell:false,
  env:{...process.env,TERM:'dumb',NO_COLOR:'1'}
});
child.stdout.pipe(process.stdout,{end:false});
child.stderr.pipe(process.stdout,{end:false});
const timeout=setTimeout(()=>child.kill(),105000);
child.on('error',()=>{clearTimeout(timeout);process.exitCode=1;});
child.on('close',(code)=>{clearTimeout(timeout);process.exitCode=code??1;});
