import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {Ledger,MockDevices} from '../packages/db/src/index.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';
import {makeProtocolFixture} from '../tests/helpers/server/legacy-preview/protocol-fixture.ts';
import {ProtocolFixtureSources} from '../packages/protocol/src/preview.ts';

const owner={tenant:'test',actor:'owner'},thread='CDEMO:1700000000.000001';
test('Mock review is read-only, restricted to the original actor and thread, and never returns transport data',async t=>{
  const ledger=new Ledger(':memory:'),devices=new MockDevices(':memory:');
  t.after(()=>{devices.close();ledger.close();});
  const driver=new MockDriver(),plane=new ControlPlane(ledger,driver,'mock');
  const scope={tenant:owner.tenant,...ProtocolFixtureSources.slack};
  const {task}=plane.receiveExternal(scope,owner,{...ProtocolFixtureSources.slack,thread,messageId:randomUUID(),text:'sensitive prompt'},()=>true)!;
  const running=await plane.tick(owner,task.id);
  driver.finish(running!.externalId!);
  await plane.tick(owner,task.id);
  const claim=ledger.claimDelivery(scope,Date.now(),30_000,1)!;
  assert.equal(ledger.settleDelivery(claim.id,claim.token,{state:'review'}),true);
  const fixture=makeProtocolFixture(()=>undefined,'a'.repeat(64));
  const app=makeApp(plane,request=>{
    const actor=request.headers.get('authorization');
    return actor?{...owner,actor}:undefined;
  },devices,undefined,undefined,false,fixture);
  const get=(actor=owner.actor,path='review',target=thread)=>app.request('/v1/mock/channels/slack/receipts/'+path+
    '?thread='+encodeURIComponent(target),{headers:actor?{authorization:actor}:{}});
  assert.equal((await get('')).status,401);
  assert.deepEqual(await (await get('second')).json(),{review:[]});
  assert.deepEqual(await (await get(owner.actor,'review','CDEMO:1700000000.000002')).json(),{review:[]});
  const response=await get();
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),{review:[{id:claim.id,taskId:task.id,taskState:'succeeded',attempts:1}]});
  const acknowledgement=await app.request('/v1/mock/channels/slack/receipts/ack',{
    method:'POST',headers:{authorization:owner.actor,'content-type':'application/json'},body:JSON.stringify({id:claim.id,thread}),
  });
  assert.equal(acknowledgement.status,404);
  assert.equal(ledger.deliveryStatus(owner,task.id)?.state,'review');
});
