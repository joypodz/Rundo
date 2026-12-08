import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {Ledger} from '../packages/db/src/index.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';

test('risk review survives restart and only acknowledges exact blocked action; never grants execution',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-risk-review-')),file=join(dir,'test.sqlite');
  let now=Date.now(),db=new Ledger(file,()=>now);
  t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
  const owner={tenant:'fixture',actor:'owner'};
  const {task}=db.receive(owner,{channel:'web',installation:'preview',thread:'risk',messageId:randomUUID(),text:'synthetic'},'preview-mock',60_000);
  const app=()=>makeApp(new ControlPlane(db,new MockDriver(),'preview-mock'),request=>{
    const actor=request.headers.get('authorization');
    return actor?{...owner,actor}:undefined;
  });
  const path='/v1/tasks/'+task.id+'/risk-reviews';
  const call=(url:string,body?:unknown,actor='owner')=>app().request(url,{
    method:body===undefined?'GET':'POST',headers:{authorization:actor,'content-type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  const input={action:{kind:'file',action:'write',path:'.ssh/private-test'},requestId:randomUUID()};
  assert.equal((await call(path,input,'')).status,401);
  assert.equal((await call(path,input,'other')).status,404);
  const started=await call(path,input);
  assert.equal(started.status,201);
  const payload=await started.text();
  assert.doesNotMatch(payload,/private-test|\.ssh/);
  const card=JSON.parse(payload).review;
  assert.equal(card.reason,'protected-workspace-path');
  assert.equal(card.executionAuthorized,false);
  assert.equal((await call(path,input)).status,200);
  assert.equal((await call(path,{...input,action:{...input.action,path:'.ssh/changed'}})).status,409);
  db.close();db=new Ledger(file,()=>now);
  assert.deepEqual(await (await call(path)).json(),{reviews:[card]});
  assert.equal((await call(path,undefined,'other')).status,404);
  const decision=path+'/'+card.id+'/decision';
  assert.equal((await call(decision,{digest:'0'.repeat(64),decision:'acknowledged'})).status,409);
  const ack={digest:card.digest,decision:'acknowledged'};
  assert.equal((await call(decision,ack,'other')).status,404);
  const reviewed=await (await call(decision,ack)).json() as {review:{state:string;executionAuthorized:boolean}};
  assert.equal(reviewed.review.state,'acknowledged');
  assert.equal(reviewed.review.executionAuthorized,false);
  assert.equal((await call(decision,ack)).status,200);
  assert.equal((await call(decision,{...ack,decision:'rejected'})).status,409);
  assert.equal(db.get(owner,task.id)?.approval?.state,'pending');
  const next=await (await call(path,{...input,requestId:randomUUID()})).json() as {review:{id:string;digest:string}};
  now+=120_001;
  assert.equal((await call(path+'/'+next.review.id+'/decision',{digest:next.review.digest,decision:'acknowledged'})).status,409);
  assert.match(await (await call(path)).text(),/expired/);
});
