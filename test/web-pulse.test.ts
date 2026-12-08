import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createMockHostedLeases} from '../tests/helpers/server/mock-hosted-leases.ts';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';
import {webPulseScript} from '../apps/web/src/web-pulse.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';
import {Ledger,MockDevices} from '../packages/db/src/index.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';

test('authenticated Web pulse reports only active device counts and no actual billing',async t=>{
  let now=1000;
  const db=new Ledger(':memory:'),devices=new MockDevices(':memory:',()=>now);
  t.after(()=>{devices.close();db.close();});
  const owner={tenant:'fixture',actor:'owner'},other={...owner,actor:'other'};
  const node={v:1 as const,nodeId:'private-node'};
  const {leaseId}=devices.request(owner,{...node,op:'register',requestId:randomUUID()});
  assert.ok(leaseId);
  devices.request(owner,{...node,leaseId,op:'status',seq:1,state:'busy'});
  devices.request(other,{...node,op:'register',requestId:randomUUID()});
  const api=new ControlPlane(db,new MockDriver(),'preview-mock');
  const app=makeApp(api,req=>{
    const actor=req.headers.get('authorization');
    return actor?{tenant:owner.tenant,actor}:undefined;
  },devices);
  const path='/v1/web/pulse',headers={authorization:owner.actor};
  assert.equal((await app.request(path)).status,401);
  const response=await app.request(path,{headers});
  assert.equal(response.headers.get('cache-control'),'no-store');
  const body=await response.text();
  assert.doesNotMatch(body,/private-node|leaseId/);
  assert.deepEqual(JSON.parse(body),{v:1,mode:'mock-only',storage:'sqlite',billing:'not-connected',nodes:{online:1,idle:0,busy:1}});
  now+=181_000;
  const expired=await (await app.request(path,{headers})).json() as {nodes:unknown};
  assert.deepEqual(expired.nodes,{online:0,idle:0,busy:0});
});

test('Web pulse discards stale replies on token change and pauses when hidden',async()=>{
  const output={textContent:''};
  let openSection='',clickBudget:()=>void=()=>{};
  const button={textContent:'',hidden:true,disabled:true,addEventListener(_type:string,click:()=>void){clickBudget=click;}};
  let visibility:()=>void=()=>{};
  const document={visibilityState:'visible',addEventListener:(_type:string,listener:()=>void)=>{visibility=listener;}};
  const requests:{options:RequestInit;reply:ReturnType<typeof Promise.withResolvers<Response>>}[]=[];
  let id=0;
  const callbacks=vm.runInNewContext("let token='',operation,settingsActive=false;\n"+webPulseScript+"\n({set(value){token=value;startPulse(value);},lock(){token='';stopPulse();}})",{
    by:(id:string)=>id==='web-pulse-budget'?button:output,document,AbortController,setTimeout:()=>++id,clearTimeout:()=>{},
    openLocalSettings:(panel:string)=>{openSection=panel;},

    fetch:async (path:string,options:RequestInit)=>{
      assert.equal(path,'/v1/web/pulse');assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');
      const reply=Promise.withResolvers<Response>();requests.push({options,reply});return reply.promise;
    },
  });
  const settle=()=>new Promise<void>(resolve=>setImmediate(resolve));
  const answer=(storage='sqlite')=>Response.json({v:1,mode:'mock-only',storage,billing:'not-connected',nodes:{online:0,idle:0,busy:0},
    mockBudget:{unit:'mock-credit',timeZone:'UTC',used:3,dailyLimit:5,extra:'forged private value'}});
  callbacks.set('one');
  assert.equal(requests.length,1);
  callbacks.set('two');
  assert.equal(requests[0].options.signal?.aborted,true);
  requests[0].reply.resolve(answer());
  await settle();assert.match(output.textContent,/核对/);assert.equal(button.hidden,true);
  requests[1].reply.resolve(answer());
  await settle();assert.match(output.textContent,/已连接/);
  assert.equal(button.hidden,false);
  assert.equal(button.textContent,'今日模拟额度（UTC）：3 / 5 点');
  clickBudget();assert.equal(openSection,'safety');

  document.visibilityState='hidden';visibility();
  assert.match(output.textContent,/已暂停/);assert.equal(button.textContent,'');
  document.visibilityState='visible';visibility();
  assert.equal(requests.length,3);
  requests[2].reply.resolve(answer('postgres'));await settle();
  assert.match(output.textContent,/PostgreSQL/);assert.equal(button.hidden,true);
  callbacks.set('two');
  callbacks.lock();
  assert.equal(requests[3].options.signal?.aborted,true);
  requests[3].reply.resolve(answer());
  await settle();assert.match(output.textContent,/未连接/);assert.equal(button.hidden,true);
});

test('only the opted-in owner budget is projected and clearing the limit hides it',async t=>{
  const db=new Ledger(':memory:'),budgetDb=new DatabaseSync(':memory:');
  t.after(()=>{budgetDb.close();db.close();});
  const hosted=createMockHostedLeases(budgetDb,()=>86_401_000,true);
  const who={tenant:'fixture',actor:'private-owner'},other={...who,actor:'other'};
  hosted.setBudget(who,null,0);
  const api=new ControlPlane(db,new MockDriver(),'preview-mock');
  const app=makeApp(api,request=>{
    const actor=request.headers.get('authorization');
    return actor===who.actor?who:actor===other.actor?other:undefined;
  },undefined,undefined,undefined,false,undefined,false,false,undefined,hosted);
  const path='/v1/web/pulse';
  assert.equal((await app.request(path)).status,401);
  const read=async(actor:string)=>await (await app.request(path,{headers:{authorization:actor}})).json() as
    {billing:string;mockBudget?:{unit:string;timeZone:string;used:number;dailyLimit:number}};
  const self=await read(who.actor);
  assert.deepEqual(self.mockBudget,{unit:'mock-credit',timeZone:'UTC',used:0,dailyLimit:0});
  assert.equal(self.billing,'not-connected');
  assert.doesNotMatch(JSON.stringify(self),/private-owner|dayStart|remaining|held/);
  assert.equal((await read(other.actor)).mockBudget,undefined);
  hosted.setBudget(who,0,null);
  assert.equal((await read(who.actor)).mockBudget,undefined);
});
