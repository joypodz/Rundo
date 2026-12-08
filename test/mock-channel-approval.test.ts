import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import test from 'node:test';
import {Ledger} from '../packages/db/src/index.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';
import {makeProtocolFixture} from '../tests/helpers/server/legacy-preview/protocol-fixture.ts';

test('synthetic channel approval requires the original owner, thread, and exact action digest',async t=>{
  const db=new Ledger(':memory:');t.after(()=>db.close());
  const owner={tenant:'t',actor:'owner'},scope={tenant:'t',channel:'slack',installation:'slack-fixture'} as const;
  const thread='CFIXTURE:1767225591.000001',otherThread='CFIXTURE:1767225591.000002';
  const plane=new ControlPlane(db,new MockDriver(),'preview-mock',()=>60_000);
  const task=plane.receiveExternal(scope,owner,{channel:'slack',installation:scope.installation,thread,
    messageId:'update',text:'private fixture prompt'},()=>true)!.task;
  const fixture=makeProtocolFixture((s,p,e)=>plane.receiveExternal(s,p,e,()=>true),randomBytes(32).toString('hex'));
  const app=makeApp(plane,r=>{
    const actor=r.headers.get('authorization');
    return actor?{tenant:'t',actor}:undefined;
  },undefined,undefined,undefined,false,fixture);
  const path='/v1/mock/channels/slack/approvals';
  const list=(actor:string,id:string)=>app.request(path+'?thread='+encodeURIComponent(id),{headers:{authorization:actor}});
  assert.equal((await list('',thread)).status,401);
  assert.deepEqual(await (await list('other',thread)).json(),{approvals:[]});
  assert.deepEqual(await (await list('owner',otherThread)).json(),{approvals:[]});
  const cards=await (await list('owner',thread)).text();
  assert.doesNotMatch(cards,/private fixture prompt/);
  assert.deepEqual(JSON.parse(cards),{approvals:[{taskId:task.id,approvalId:task.approval!.id,
    actionDigest:task.approval!.actionDigest,expiresAt:task.approval!.expiresAt}]});
  const asCards=await app.request(path+'?format=card&thread='+encodeURIComponent(thread),{headers:{authorization:'owner'}});
  assert.equal(asCards.status,200);
  const cardBody=await asCards.text();
  assert.doesNotMatch(cardBody,/private fixture prompt/);
  const {cards:[card]}=JSON.parse(cardBody) as {cards:Array<{kind:string;actions:Array<{payload:unknown}>}>};
  assert.equal(card.kind,'approval_card');
  assert.equal(card.actions.length,2);
  const input=card.actions[0].payload as {thread:string;taskId:string;approvalId:string;actionDigest:string;decision:string};
  assert.deepEqual(input,{thread,taskId:task.id,approvalId:task.approval!.id,actionDigest:task.approval!.actionDigest,decision:'approve'});
  const decide=(body:unknown,actor='owner',provider='slack')=>app.request('/v1/mock/channels/'+provider+'/approvals/decide',
    {method:'POST',headers:{authorization:actor,'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await decide(input,'other')).status,404);
  assert.equal((await decide({...input,thread:otherThread})).status,404);
  assert.equal((await decide(input,'owner','feishu')).status,404);
  assert.equal((await decide({...input,actionDigest:'0'.repeat(64)})).status,409);
  assert.equal(db.get(owner,task.id)?.approval?.state,'pending');
  const done={taskId:task.id,state:'approved'};
  assert.deepEqual(await (await decide(input)).json(),done);
  assert.deepEqual(await (await decide(input)).json(),done);
  assert.equal((await decide({...input,decision:'reject'})).status,409);
  assert.deepEqual(await (await list('owner',thread)).json(),{approvals:[]});
});
