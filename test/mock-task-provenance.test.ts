import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {mockTaskProvenanceRoutes} from '../tests/helpers/server/legacy-preview/mock-task-provenance.ts';
import {webTaskProvenanceScript} from '../apps/web/src/web-task-provenance.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {Ledger} from '../packages/db/src/index.ts';

const who={tenant:'provenance',actor:'owner'};
const fixture=(text:string)=>({channel:'cli' as const,installation:'private-fixture',thread:'private-fixture-thread',messageId:randomUUID(),text});

test('Mock provenance distinguishes approval, original attachment and recorded terminal state',async t=>{
  let now=Date.now();
  const db=new Ledger(':memory:',()=>now);t.after(()=>db.close());
  const driver=new MockDriver(),api=new ControlPlane(db,driver,'preview-mock',()=>60_000,true);
  const task=api.receive(who,fixture('private-fixture-prompt')).task;
  const app=makeApp(api,req=>{const actor=req.headers.get('authorization');return actor?{...who,actor}:undefined;});
  const path=(id:string)=>'/v1/mock/tasks/'+id+'/provenance';
  const read=(id:string,actor='owner')=>app.request(path(id),{headers:{authorization:actor}});
  const snapshot=async(id:string)=>await (await read(id)).json() as {source:unknown;phases:unknown};
  assert.equal((await app.request(path(task.id))).status,401);
  assert.equal((await read(task.id,'foreign')).status,404);
  assert.deepEqual(await snapshot(task.id),{v:1,mockOnly:true,source:{channel:'cli',admission:'internal'},
    phases:{approval:'pending',execution:'not-attached',result:'not-recorded'}});
  const gate=task.approval!;
  api.approve(who,task.id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
  driver.loseStartReply=true;
  await api.tick(who,task.id);
  assert.deepEqual((await snapshot(task.id)).phases,{approval:'approved',execution:'unconfirmed',result:'not-recorded'});
  now+=10_000;
  await api.tick(who,task.id);
  const running=api.get(who,task.id);
  assert.equal(running?.state,'running');
  const child=api.spawnMockChild(who,task.id,{requestId:randomUUID(),prompt:'private-child'})!.id;
  assert.deepEqual((await snapshot(child)).source,{channel:'cli',admission:'child'});
  assert.deepEqual((await snapshot(task.id)).phases,{approval:'approved',execution:'attached',result:'not-recorded'});
  driver.finish(running!.externalId!);
  await api.tick(who,task.id);
  const result=await snapshot(task.id);
  assert.deepEqual(result.phases,{approval:'approved',execution:'attached',result:'succeeded'});
  for(const privateValue of [task.id,child,running!.externalId!,gate.actionDigest,'private-fixture',who.actor])
    assert.ok(!JSON.stringify(result).includes(privateValue));
  const rejected=db.receive(who,fixture('private rejected'),'other-driver').task;
  assert.equal((await read(rejected.id)).status,404);
});

test('provenance rejects unexpected stored fields and does not invent a missing terminal record',async()=>{
  const row={channel:'web',admission:'internal',approval:null,state:'succeeded',originalAttached:true,terminalRecorded:false};
  let corrupted=false;
  const app=mockTaskProvenanceRoutes(()=>who,()=>corrupted?{...row,prompt:'sensitive'}:row);
  const url='/v1/mock/tasks/'+randomUUID()+'/provenance';
  const missing=await app.request(url);
  assert.equal(missing.headers.get('cache-control'),'no-store');
  assert.deepEqual((await missing.json() as {phases:unknown}).phases,
    {approval:'not-recorded',execution:'attached',result:'not-recorded'});
  corrupted=true;
  const wrong=await app.request(url);
  assert.equal(wrong.status,409);
  assert.doesNotMatch(await wrong.text(),/sensitive|prompt/);
});

test('Web provenance drops a late identity and clears stale or revoked stages',async()=>{
  type Element={hidden?:boolean;disabled?:boolean;textContent?:string};
  const elements=new Map<string,Element>();
  const by=(id:string)=>{if(!elements.has(id))elements.set(id,{});return elements.get(id)!;};
  const delayed=Promise.withResolvers<unknown>();
  const good={v:1,mockOnly:true,source:{channel:'web',admission:'confirmed-plan'},
    phases:{approval:'approved',execution:'attached',result:'succeeded'}};
  const responses=[
    {ok:true,json:()=>delayed.promise},{ok:true,json:()=>good},{ok:false,status:404},
  ];
  const context=vm.createContext({by,AbortController,setTimeout,clearTimeout,token:'one',target:{value:'first'},
    selected:{id:'first',mockProvenance:true},fetch:()=>Promise.resolve(responses.shift()),
  });
  const api=vm.runInContext(webTaskProvenanceScript+'\n({loadProvenance,clearProvenance,invalidateProvenance})',context);
  const stale=api.loadProvenance();
  await Promise.resolve();
  api.clearProvenance();
  vm.runInContext("token='two'; target.value='second'; selected={id:'second',mockProvenance:true};",context);
  await api.loadProvenance();
  assert.equal(by('task-provenance-source').textContent,'Web · 已确认计划');
  delayed.resolve({...good,source:{channel:'cli',admission:'child'}});
  await stale;
  assert.equal(by('task-provenance-source').textContent,'Web · 已确认计划');
  assert.equal(by('task-provenance-fields').hidden,false);
  api.invalidateProvenance();
  assert.equal(by('task-provenance-fields').hidden,true);
  assert.equal(by('task-provenance-result').textContent,'');
  await api.loadProvenance();
  assert.equal(by('task-provenance-fields').hidden,true);
  assert.match(by('task-provenance-status').textContent??'',/不可用/);
  api.clearProvenance();
  assert.equal(by('task-provenance-status').textContent,'');
});
