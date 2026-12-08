import assert from 'node:assert/strict';
import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {ProtocolFixtureSources} from '../packages/protocol/src/preview.ts';
import {Ledger} from '../packages/db/src/index.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';
import {makeProtocolFixture} from '../tests/helpers/server/legacy-preview/protocol-fixture.ts';

test('signed simulated stop is pinned to its original task thread, idempotent over restart, and waits for worker confirmation',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-channel-stop-')),file=join(dir,'ledger.sqlite');
  const driver=new MockDriver(),owner={tenant:'fixture',actor:'operator'};
  let db=new Ledger(file),plane=new ControlPlane(db,driver,'preview-mock');
  t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
  const key=randomBytes(32).toString('hex');
  const signatureKey=createHmac('sha256',Buffer.from(key,'hex')).update('rundo/fixture/slack/v1').digest('hex');
  const timestamp=String(Math.floor(Date.now()/1000)),id=()=>randomUUID().replaceAll('-','');
  const original=timestamp+'.000001',other=timestamp+'.000003';
  const post=async(thread:string,messageId:string,text:string,options:{bad?:boolean;portable?:boolean}={})=>{
    const fixture=makeProtocolFixture((scope,who,event)=>plane.receiveExternal(scope,who,event,()=>true),key,
      options.portable?undefined:(who,event,taskId)=>db.stopFromMockThread(who,event,taskId));
    const app=makeApp(plane,()=>owner,undefined,undefined,undefined,false,fixture);
    const body=JSON.stringify({type:'event_callback',team_id:'TFIXTURE',api_app_id:'AFIXTURE',event_id:messageId,
      event:{type:'app_mention',user:'UFIXTURE',channel:'CFIXTURE',ts:timestamp+'.000002',thread_ts:thread,text:'<@UBOTFIXTURE> '+text}});
    const signature=options.bad?'wrong':'v0='+createHmac('sha256',signatureKey).update('v0:'+timestamp+':').update(body).digest('hex');
    return app.request('/v1/mock/channels/slack',{method:'POST',body,headers:{'content-type':'application/json',
      'x-slack-request-timestamp':timestamp,'x-slack-signature':signature}});
  };
  const submit=async(thread:string)=>{
    const reply=await post(thread,id(),'synthetic work');
    assert.equal(reply.status,201);
    return (await reply.json() as {id:string}).id;
  };
  const first=await submit(original),second=await submit(other);
  const running=await plane.tick(owner,first);
  assert.equal(running?.state,'running');
  assert.equal((await post(original,id(),'/stop')).status,400);
  assert.equal((await post(original,id(),'/stop '+first,{portable:true})).status,409);
  assert.equal((await post(original,id(),'/stop '+first,{bad:true})).status,401);
  assert.equal((await post(other,id(),'/stop '+first)).status,404);
  const stopEvent=id();
  assert.deepEqual(await (await post(original,stopEvent,'/stop '+first)).json(),
    {action:'stop',taskId:first,state:'cancel_requested',duplicate:false});
  assert.equal((await post(other,stopEvent,'/stop '+second)).status,409);
  assert.equal((await post(original,stopEvent,'not a control')).status,409);
  assert.equal(db.get(owner,second)?.state,'queued');
  db.close();db=new Ledger(file);plane=new ControlPlane(db,driver,'preview-mock');
  assert.deepEqual(await (await post(original,stopEvent,'/stop '+first)).json(),
    {action:'stop',taskId:first,state:'cancel_requested',duplicate:true});
  driver.finish(running!.externalId!,'cancelled');
  assert.equal((await plane.tick(owner,first))?.state,'cancelled');
  assert.deepEqual(await (await post(original,stopEvent,'/stop '+first)).json(),
    {action:'stop',taskId:first,state:'cancelled',duplicate:true});
  const fixture=makeProtocolFixture((scope,who,event)=>plane.receiveExternal(scope,who,event,()=>true),key);
  const view=makeApp(plane,req=>req.headers.get('authorization')==='Bearer fixture'?owner:undefined,
    undefined,undefined,undefined,false,fixture);
  const path='/v1/mock/channels/slack/preview?thread=';
  const auth={headers:{authorization:'Bearer fixture'}};
  assert.equal((await view.request(path+'CFIXTURE:'+original)).status,401);
  assert.equal((await view.request(path+'wrong-input',auth)).status,400);
  const firstView=await view.request(path+'CFIXTURE:'+original,auth);
  assert.equal(firstView.status,200);
  assert.deepEqual(await firstView.json(),{
    v:1,mockOnly:true,provider:'slack',thread:'CFIXTURE:'+original,pending:[],
    ready:[{taskId:first,state:'cancelled'}],review:[],
  });
  const again=await (await view.request(path+'CFIXTURE:'+original,auth)).json() as {ready:unknown[]};
  assert.equal(again.ready.length,1); // Reading did not acknowledge, claim or send the receipt.
  const sibling=await (await view.request(path+'CFIXTURE:'+other,auth)).json() as {ready:unknown[]};
  assert.deepEqual(sibling.ready,[]);
  const scope={tenant:owner.tenant,...ProtocolFixtureSources.slack};
  const pendingPlane=new ControlPlane(db,driver,'preview-mock',()=>60_000);
  const pending=pendingPlane.receiveExternal(scope,owner,{channel:'slack',installation:scope.installation,
    thread:'CFIXTURE:'+original,messageId:id(),text:'private fixture body'},()=>true)!.task;
  const delivery=db.claimDelivery(scope,Date.now(),1000,3);
  assert.ok(delivery);
  assert.equal(db.settleDelivery(delivery.id,delivery.token,{state:'review'}),true);
  const raw=await (await view.request(path+'CFIXTURE:'+original,auth)).text();
  assert.doesNotMatch(raw,/private fixture body|approvalId|actionDigest|receiptId/);
  assert.deepEqual(JSON.parse(raw),{
    v:1,mockOnly:true,provider:'slack',thread:'CFIXTURE:'+original,
    pending:[{taskId:pending.id,expiresAt:pending.approval!.expiresAt}],ready:[],
    review:[{taskId:first,taskState:'cancelled',attempts:1}],
  });
});
