import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registryState, validateRecovery } from './recover-stable-1163.mjs';
const hash='sha512-zeglfZTq7TST0JtKZYKNfdpLDMqo+aFwVJtTT+i9d6h1XSSmI1mUcPlXwGY0wq8cTJv6QBLQH5loexzod+A41g==';
const tagSha='6bbe0bba2cebbfbf49a97c40a778e9009095141a';
test('retains latest and reuses an exact matching existing npm version without a new write', () => {
  const pack={name:'chvm','dist-tags':{latest:'1.16.2'},versions:{}};
  assert.equal(registryState(pack),'absent');
  assert.throws(()=>registryState({...pack,'dist-tags':{latest:'1.16.4'}}));
  assert.throws(()=>registryState({...pack,versions:{'1.16.3':{dist:{integrity:'different'}}}}));
  assert.equal(registryState({...pack,'dist-tags':{latest:'1.16.3'},versions:{'1.16.3':{dist:{integrity:hash}}}}),'exact');
});
test('only admits a sole reviewed main request bound to the existing release tag', () => {
  const before='a'.repeat(40), after='b'.repeat(40);
  const env={GITHUB_REPOSITORY:'amirkabiri/chvm',GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'push',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:after,GITHUB_ACTOR_ID:'4',GITHUB_REPOSITORY_OWNER_ID:'4',GITHUB_REPOSITORY_ID:'12'};
  const event={repository:{full_name:'amirkabiri/chvm',id:12,owner:{id:4}},sender:{id:4},ref:env.GITHUB_REF,deleted:false,forced:false,before,after};
  const commit={sha:after,parents:[{sha:before}],files:[{filename:'.github/npm-stable-1163-recovery.json',status:'added'}]};
  const manifest={version:'1.16.3', tagSha, sourceSha:'af2fc6e5b104d3dbdac909dbe70099f1553b06f8',sourceRun:'48783329810',artifactId:'16521198767',integrity:hash};
  const tag={ref:'refs/tags/v1.16.3',object:{type:'commit',sha:tagSha}};
  assert.doesNotThrow(()=>validateRecovery(event,env,commit,manifest,tag));
  const finalize={...commit,files:[{filename:'.github/npm-stable-1163-finalize.json',status:'added'}]};
  assert.doesNotThrow(()=>validateRecovery(event,env,finalize,manifest,tag,true));
  assert.throws(()=>validateRecovery(event,env,finalize,manifest,tag));
  assert.throws(()=>validateRecovery(event,env,commit,manifest,tag,true));
  assert.throws(()=>validateRecovery(event,env,commit,manifest,{...tag,object:{...tag.object,sha:after}}));
  assert.throws(()=>validateRecovery({...event,forced:true},env,commit,manifest,tag));
  assert.throws(()=>validateRecovery(event,env,{...commit,files:[...commit.files,{filename:'package.json'}]},manifest,tag));
  assert.throws(()=>validateRecovery(event,env,commit,{...manifest,integrity:'other'},tag));
});
