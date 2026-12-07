import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import test from 'node:test';
import {Ledger,MockDevices} from '../packages/db/src/index.ts';
import {MockDriver} from '../packages/agent-drivers/src/mock.ts';
import {ControlPlane} from '../apps/server/src/control-plane.ts';
import {makeApp} from '../apps/server/src/app.ts';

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
