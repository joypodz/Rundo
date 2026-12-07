import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';
import {webPulseScript} from '../apps/server/src/web-pulse.ts';
import {ControlPlane} from '../apps/server/src/control-plane.ts';
import {makeApp} from '../apps/server/src/app.ts';
import {Ledger,MockDevices} from '../packages/db/src/index.ts';
import {MockDriver} from '../packages/agent-drivers/src/mock.ts';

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
  let visibility:()=>void=()=>{};
  const document={visibilityState:'visible',addEventListener:(_type:string,listener:()=>void)=>{visibility=listener;}};
  const requests:{options:RequestInit;reply:ReturnType<typeof Promise.withResolvers<Response>>}[]=[];
  let id=0;
  const callbacks=vm.runInNewContext("let token='';\n"+webPulseScript+"\n({set(value){token=value;startPulse(value);},lock(){token='';stopPulse();}})",{
    by:()=>output,document,AbortController,setTimeout:()=>++id,clearTimeout:()=>{},
    fetch:async (path:string,options:RequestInit)=>{
      assert.equal(path,'/v1/web/pulse');assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');
      const reply=Promise.withResolvers<Response>();requests.push({options,reply});return reply.promise;
    },
  });
  const settle=()=>new Promise<void>(resolve=>setImmediate(resolve));
  const answer=()=>Response.json({v:1,mode:'mock-only',storage:'sqlite',billing:'not-connected',nodes:{online:0,idle:0,busy:0}});
  callbacks.set('one');
  assert.equal(requests.length,1);
  callbacks.set('two');
  assert.equal(requests[0].options.signal?.aborted,true);
  requests[0].reply.resolve(answer());
  await settle();assert.match(output.textContent,/核对/);
  requests[1].reply.resolve(answer());
  await settle();assert.match(output.textContent,/已连接/);
  document.visibilityState='hidden';visibility();
  assert.match(output.textContent,/已暂停/);
  document.visibilityState='visible';visibility();
  assert.equal(requests.length,3);
  callbacks.lock();
  assert.equal(requests[2].options.signal?.aborted,true);
  requests[2].reply.resolve(answer());
  await settle();assert.match(output.textContent,/未连接/);
});
