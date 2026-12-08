import {previewControlPlane} from '../tests/helpers/server/preview-control-plane.ts';
import assert from 'node:assert/strict';
import {createHmac,randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {Ledger} from '../packages/db/src/index.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';

const who={tenant:'test',actor:'owner'};
const key=randomBytes(32).toString('hex');
const incoming={channel:'cli',installation:'fixture',thread:'local',messageId:'agent-status',text:'private fixture'} as const;

test('signed synthetic webhook reconciles one original execution, including lost replies and restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-agent-callback-')),file=join(dir,'task.sqlite');
  let db=new Ledger(file);
  t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
  const app=()=>makeApp(previewControlPlane(db,new MockDriver(),'preview-mock'),req=>{
    const actor=req.headers.get('authorization');return actor?{...who,actor}:undefined;
  },undefined,undefined,undefined,false,undefined,false,false,undefined,undefined,key);
  const {task}=db.receive(who,incoming,'preview-mock');
  assert.equal(db.begin(who,task.id),true);db.attach(who,task.id,'remote-fixture');
  const path='/v1/mock/tasks/'+task.id+'/agent-callback';
  const request=(value:object,actor='owner',signedBody?:object,stamp=Date.now())=>{
    const time=String(stamp),body=JSON.stringify(value);
    const signed=createHmac('sha256',Buffer.from(key,'hex')).update('rundo/mock-agent/v1\n'+task.id+'\n'+time+'\n')
      .update(signedBody?JSON.stringify(signedBody):body).digest('hex');
    return app().request(path,{method:'POST',body,headers:{
      authorization:actor,'content-type':'application/json','x-rundo-agent-time':time,'x-rundo-agent-signature':'v1='+signed,
    }});
  };
  const running={externalId:'remote-fixture',seq:1,state:'running'};
  assert.equal((await request(running,'')).status,401);
  assert.equal((await request(running,'other')).status,404);
  assert.equal((await request(running,'owner',{...running,seq:2})).status,401);
  assert.equal((await request(running,'owner',undefined,Date.now()-400_000)).status,401);
  assert.equal((await request({...running,externalId:'other'})).status,404);
  assert.equal((await request({...running,seq:2})).status,409);
  assert.deepEqual(await (await request(running)).json(),{seq:1,state:'running',duplicate:false});
  assert.equal(db.flagCancel(who,task.id)?.state,'cancel_requested');
  assert.deepEqual(await (await request(running)).json(),{seq:1,state:'cancel_requested',duplicate:true});
  const finished={...running,seq:2,state:'cancelled'};
  assert.deepEqual(await (await request(finished)).json(),{seq:2,state:'cancelled',duplicate:false});
  db.close();db=new Ledger(file);
  assert.deepEqual(await (await request(finished)).json(),{seq:2,state:'cancelled',duplicate:true});
  assert.equal((await request({...finished,state:'succeeded'})).status,409);
  assert.equal((await request({...finished,seq:3})).status,409);
  assert.equal(db.receipts(who).length,1);
  assert.equal(db.get(who,task.id)?.state,'cancelled');
});

test('signed Mock completion intent fences unread operator turns without consuming sequence or blocking status observations',async t=>{
  const db=new Ledger(':memory:');t.after(()=>db.close());
  const plane=previewControlPlane(db,new MockDriver(),'preview-mock');
  const app=makeApp(plane,req=>{
    const actor=req.headers.get('authorization');return actor?{...who,actor}:undefined;
  },undefined,undefined,undefined,false,undefined,false,false,undefined,undefined,key);
  const request=(taskId:string,body:object,completion=true,actor=who.actor,wrongDomain=false)=>{
    const time=String(Date.now()),json=JSON.stringify(body);
    const signed=createHmac('sha256',Buffer.from(key,'hex'))
      .update((completion!==wrongDomain?'rundo/mock-completion/v1\n':'rundo/mock-agent/v1\n')+taskId+'\n'+time+'\n')
      .update(json).digest('hex');
    return app.request('/v1/mock/tasks/'+taskId+'/'+(completion?'request-completion':'agent-callback'),{
      method:'POST',body:json,headers:{authorization:actor,'x-rundo-agent-time':time,'x-rundo-agent-signature':'v1='+signed},
    });
  };
  const start=(messageId:string)=>{
    const id=db.receive(who,{...incoming,messageId},'preview-mock').task.id;
    assert.equal(db.begin(who,id),true);db.attach(who,id,'synthetic-'+messageId);
    const intent={externalId:'synthetic-'+messageId,seq:1,operation:'request-completion'};
    return {id,intent};
  };
  const {id,intent}=start('intent');
  assert.equal((await request(id,intent,true,'another')).status,404);
  assert.equal((await request(id,intent,true,who.actor,true)).status,401);
  assert.equal((await request(id,{...intent,state:'succeeded'})).status,400);
  const turn=plane.submitMockSteer(who,id,crypto.randomUUID(),'private steering')!;
  const deferred=await request(id,intent);
  assert.equal(deferred.status,202);
  assert.deepEqual(await deferred.json(),{state:'running',completion:'held',reason:'operator-steering'});
  assert.equal(db.claimMockSteer(who,id)?.id,turn.id);
  assert.equal((await request(id,intent)).status,202);
  db.settleMockSteer(who,id,turn.id,'acknowledged');
  plane.submitMockSteer(who,id,crypto.randomUUID(),'only delegated','delegated');
  assert.deepEqual(await (await request(id,intent)).json(),{seq:1,state:'succeeded',duplicate:false});
  assert.deepEqual(await (await request(id,intent)).json(),{seq:1,state:'succeeded',duplicate:true});
  const released=start('resolved-intent');
  const reviewed=plane.submitMockSteer(who,released.id,crypto.randomUUID(),'uncertain operator prompt')!;
  assert.equal(db.claimMockSteer(who,released.id)?.id,reviewed.id);
  db.settleMockSteer(who,released.id,reviewed.id,'review');
  assert.equal((await request(released.id,released.intent)).status,202);
  const [choice]=db.mockSteeringReviewChoices(who,released.id);
  const {state}=db.dismissMockSteeringReview(who,released.id,{...choice!,requestId:crypto.randomUUID()})!;
  assert.equal(state,'dismissed');
  assert.deepEqual(await (await request(released.id,released.intent)).json(),{seq:1,state:'succeeded',duplicate:false});
  const other=start('observation');
  const ambiguous=plane.submitMockSteer(who,other.id,crypto.randomUUID(),'ambiguous')!;
  assert.equal(db.claimMockSteer(who,other.id)?.id,ambiguous.id);
  db.settleMockSteer(who,other.id,ambiguous.id,'review');
  assert.equal((await request(other.id,other.intent)).status,202);
  assert.equal(db.flagCancel(who,other.id)?.state,'cancel_requested');
  assert.equal((await request(other.id,other.intent)).status,409);
  assert.deepEqual(await (await request(other.id,{externalId:other.intent.externalId,seq:1,state:'cancelled'},false)).json(),
    {seq:1,state:'cancelled',duplicate:false});
});
