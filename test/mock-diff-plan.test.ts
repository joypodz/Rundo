import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import test from 'node:test';
import {Ledger,MockDevices} from '../packages/db/src/index.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';

test('mock diff plans bind exact supplied base, stay private and cannot apply or launch a change',async t=>{
  const db=new Ledger(':memory:'),devices=new MockDevices(':memory:');
  t.after(()=>{devices.close();db.close();});
  const who={tenant:'fixture',actor:'owner'},driver=new MockDriver(),plane=new ControlPlane(db,driver,'preview-mock');
  const {task}=plane.receive(who,{channel:'web',installation:'preview',thread:'diff',messageId:randomUUID(),text:'synthetic'});
  const app=makeApp(plane,request=>{
    const actor=request.headers.get('authorization');
    return actor?{...who,actor}:undefined;
  },devices);
  const base='/v1/tasks/'+task.id+'/diff-plans';
  const original='legacy line',next='new line\n第二行\n';
  const fixture={requestId:randomUUID(),target:'sample.ts',before:original,after:next,
    baseDigest:createHash('sha256').update(original).digest('hex')};
  const post=(body:object,authorization='owner')=>app.request(base,{method:'POST',
    body:JSON.stringify(body),headers:{authorization,'content-type':'application/json'}});
  assert.equal((await post(fixture,'')).status,401);
  assert.equal((await post(fixture,'other')).status,404);
  assert.equal((await post({...fixture,target:'../sample.ts'})).status,400);
  assert.equal((await post({...fixture,before:'stale'})).status,409);
  assert.equal((await post({...fixture,after:original})).status,409);
  const pending=await post(fixture);
  assert.equal(pending.status,201);
  const result=await pending.json() as {ref:string;nextDigest:string;applied:boolean;mockOnly:boolean};
  assert.equal(result.applied,false);
  assert.equal(result.mockOnly,true);
  assert.equal(result.nextDigest,createHash('sha256').update(next).digest('hex'));
  const again=await post(fixture);
  assert.equal(again.status,200);
  assert.equal((await again.json() as {ref:string}).ref,result.ref);
  assert.equal((await post({...fixture,after:'different proposal'})).status,409);
  const path='/v1/artifacts/'+result.ref.slice('artifact://'.length)+'/preview';
  assert.equal((await app.request(path,{headers:{authorization:'other'}})).status,404);
  const preview=await (await app.request(path,{headers:{authorization:'owner'}})).json() as {name:string;text:string};
  assert.equal(preview.name,'sample.diff');
  assert.equal(preview.text,'--- a/sample.ts\n+++ b/sample.ts\n@@ -1,1 +1,2 @@\n-legacy line\n\\ No newline at end of file\n+new line\n+第二行\n');
  assert.equal(db.get(who,task.id)?.state,'queued');
  assert.equal(driver.starts,0);
});

test('Web Mock blocks stay owner-scoped and exact selection is what approval permits in memory', async t=>{
  const db=new Ledger(':memory:'),devices=new MockDevices(':memory:');
  t.after(()=>{devices.close();db.close();});
  const owner={tenant:'fixture',actor:'owner'},driver=new MockDriver(),plane=new ControlPlane(db,driver,'preview-mock');
  const {task}=plane.receive(owner,{channel:'web',installation:'preview',thread:'block-test',messageId:randomUUID(),text:'synthetic'});
  const app=makeApp(plane,r=>r.headers.has('authorization')?{...owner,actor:r.headers.get('authorization')!}:undefined,devices);
  const path='/v1/tasks/'+task.id;
  const post=(suffix:string,body?:unknown,authorization='owner')=>app.request(path+suffix,{method:'POST',
    headers:{authorization,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
  const before='旧一\nkeep\n旧二',after='新一\nkeep\n新二\n',resultText='旧一\nkeep\n新二\n';
  const fixture={requestId:randomUUID(),target:'select.txt',before,after,baseDigest:hash(before)};
  assert.equal((await post('/diff-plans/blocks',fixture,'other')).status,404);
  assert.equal((await post('/diff-plans/blocks',{...fixture,before:'stale'})).status,409);
  const many='x\n'.repeat(129);
  assert.equal((await post('/diff-plans/blocks',{...fixture,before:many,baseDigest:hash(many)})).status,400);
  const raw=await post('/diff-plans/blocks',fixture);
  assert.equal(raw.status,200);
  const {digest,blocks}=await raw.json() as {digest:string;blocks:unknown};
  assert.deepEqual(blocks,[{index:0,line:1,before:'旧一\n',after:'新一\n'},{index:1,line:3,before:'旧二',after:'新二\n'}]);
  assert.deepEqual(db.mockArtifacts(owner,task.id),[]);
  const selected={...fixture,selection:{digest,blocks:[1]}};
  for(const bad of [{...selected,after:'changed'},{...selected,target:'other.txt'},
    {...selected,selection:{digest,blocks:[1,1]}},{...selected,selection:{digest,blocks:[2]}}]){
    assert.equal((await post('/diff-plans',bad)).status,409);
  }
  const planned=await post('/diff-plans',selected);
  assert.equal(planned.status,201);
  const {ref,nextDigest,applied}=await planned.json() as {ref:string;nextDigest:string;applied:boolean};
  assert.equal(nextDigest,hash(resultText));
  assert.equal(applied,false);
  assert.equal((await post('/diff-plans',{...selected,selection:{digest,blocks:[0]}})).status,409);
  const reviewPath='/artifacts/'+ref.slice('artifact://'.length)+'/mock-review';
  const {review}=await (await post(reviewPath)).json() as {review:{id:string;actionDigest:string}};
  const identity={reviewId:review.id,actionDigest:review.actionDigest},simulate={...identity,before,baseDigest:hash(before)};
  assert.equal((await post(reviewPath+'/simulate',simulate)).status,404);
  assert.equal((await post(reviewPath+'/decision',{...identity,decision:'approved'})).status,200);
  assert.deepEqual(await (await post(reviewPath+'/simulate',simulate)).json(),{text:resultText,resultDigest:hash(resultText),
    filesWritten:false,scope:'memory-only',mockOnly:true});
  assert.equal(driver.starts,0);
});
