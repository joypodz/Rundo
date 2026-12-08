import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';
import {makeProtocolFixture} from '../tests/helpers/server/legacy-preview/protocol-fixture.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {mockResultCard} from '../packages/channels/src/result-card.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {Ledger} from '../packages/db/src/index.ts';
import {PostgresExecutionRepository} from '../packages/db/src/postgres-execution.ts';
import {ProtocolFixtureSources} from '../packages/protocol/src/preview.ts';

test('Mock card spills Unicode text over 4000 characters without truncating it',()=>{
  assert.equal(mockResultCard('😀'.repeat(4_000)).kind,'inline');
  const log='😀'.repeat(4_001);
  assert.deepEqual(mockResultCard(log),{kind:'attachment',name:'result.log',bytes:16_004});
  const diff='--- a/test\n+++ b/test\n'+'.'.repeat(4_001);
  assert.deepEqual(mockResultCard(diff),{kind:'attachment',name:'result.diff',bytes:Buffer.byteLength(diff)});
  assert.throws(()=>mockResultCard('invalid\0text'));
});

test('Only a signed-fixture task result in its original private scope can become an attachment',async t=>{
  const db=new Ledger(':memory:');t.after(()=>db.close());
  const principal={tenant:'fixture',actor:'owner'};
  const driver=new MockDriver(),plane=new ControlPlane(db,driver,'preview-mock');
  const auth=(request:Request)=>{const token=request.headers.get('authorization');return token?{
    tenant:token==='other-tenant'?'another':'fixture',actor:token==='other-owner'?'stranger':'owner',
  }:undefined;};
  const fake=makeProtocolFixture(()=>undefined,'a'.repeat(64));
  const app=makeApp(plane,auth,undefined,undefined,undefined,false,fake);
  const submit=(provider:'slack'|'feishu',thread:string,external=true)=>{
    const source=ProtocolFixtureSources[provider],event={...source,thread,messageId:randomUUID(),text:'private request'};
    return db.receive(principal,event,'preview-mock',undefined,external).task.id;
  };
  const complete=async(id:string,summary:string)=>{
    const running=await plane.tick(principal,id);
    driver.executions.set(running!.externalId!,{state:'succeeded',summary});
    await plane.tick(principal,id);
  };
  const slack='CFIXTURE:1700000000.000004',feishu='oc_fixture:om_fixture';
  const summary='diff --git a/f b/f\n'+'.'.repeat(4_001);
  const id=submit('slack',slack);
  const cardPath=(provider:string,thread:string,taskId=id)=>'/v1/mock/channels/'+provider+'/tasks/'+taskId+'/result?thread='+encodeURIComponent(thread);
  const get=(path:string,token='owner')=>app.request(path,{headers:token?{authorization:token}:{}});
  assert.equal((await get(cardPath('slack',slack))).status,404);
  await complete(id,summary);
  const result=await get(cardPath('slack',slack));
  assert.equal(result.status,200);
  const card=await result.json() as {result:{kind:string;name:string;path:string}};
  assert.equal(card.result.kind,'attachment');assert.equal(card.result.name,'result.diff');
  assert.doesNotMatch(JSON.stringify(card),/diff --git|private request|authorization/i);
  const download=await get(card.result.path);
  assert.equal(download.headers.get('content-disposition'),'attachment; filename="result.diff"');
  assert.equal(download.headers.get('cache-control'),'private, no-store');
  assert.match(download.headers.get('content-type')!,/^text\/plain/);
  assert.equal(await download.text(),summary);
  assert.equal((await get(card.result.path,'')).status,401);
  assert.equal((await get(card.result.path,'other-owner')).status,404);
  assert.equal((await get(card.result.path,'other-tenant')).status,404);
  assert.equal((await get(card.result.path.replace('000004','000005'))).status,404);
  assert.equal((await get(card.result.path.replace('/slack/','/feishu/'))).status,404);
  const forged=submit('slack',slack,false);await complete(forged,summary);
  assert.equal((await get(cardPath('slack',slack,forged))).status,404);
  const second=submit('feishu',feishu);await complete(second,'a'.repeat(4_001));
  const long=await (await get(cardPath('feishu',feishu,second))).json() as {result:{name:string;path:string}};
  assert.equal(long.result.name,'result.log');
  assert.equal(await (await get(long.result.path)).text(),'a'.repeat(4_001));
  const short=submit('feishu',feishu);await complete(short,'synthetic summary');
  const inline=await (await get(cardPath('feishu',feishu,short))).json() as {result:unknown};
  assert.deepEqual(inline.result,{kind:'inline',text:'synthetic summary'});
  assert.equal((await get(cardPath('feishu',feishu,short).replace('/result?','/result/attachment?'))).status,404);
});

test('PostgreSQL result lookup uses bound source and owner filters',async()=>{
  const db=new PostgresExecutionRepository({async query<T>(sql:string,values?:readonly unknown[]){
    assert.match(sql,/tenant=\$1[\s\S]*actor=\$2[\s\S]*id=\$3[\s\S]*channel=\$4[\s\S]*installation=\$5[\s\S]*thread=\$6/);
    assert.match(sql,/external_source AND driver_id='preview-mock'/);
    assert.deepEqual(values,['tenant','owner','task','feishu',ProtocolFixtureSources.feishu.installation,'original']);
    return {rows:[] as T[]};
  }});
  assert.equal(await db.scopedMockChannelResult({tenant:'tenant',actor:'owner'},'task','original',ProtocolFixtureSources.feishu),undefined);
});
