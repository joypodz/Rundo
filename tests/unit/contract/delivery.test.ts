import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { Ledger } from '../../helpers/server/data/index.ts';
import { MockDriver } from '../../helpers/agent-drivers/in-memory-driver.ts';
import { ControlPlane } from '../../helpers/server/legacy-preview/control-plane.ts';
import { ExternalDispatcher, type Reply } from '../../../packages/channels/src/index.ts';

const owner={tenant:'team',actor:'alice'};
const scope={tenant:owner.tenant,channel:'feishu',installation:'bot-a'} as const;
const event={channel:scope.channel,installation:scope.installation,thread:'original',messageId:'incoming',text:'do not expose private prompt'};
async function complete(cp:ControlPlane,driver:MockDriver,id:string){
  const started=await cp.tick(owner,id);
  driver.finish(started!.externalId!);
  assert.equal((await cp.tick(owner,id))?.state,'succeeded');
}

test('外部服务收到原线程回执但丢响应后，重开账本重试不会重复发送',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-outbox-'));const path=join(dir,'ledger.sqlite');
  let ledger=new Ledger(path);t.after(async()=>{ledger.close();await rm(dir,{recursive:true,force:true});});
  const driver=new MockDriver(), cp=new ControlPlane(ledger,driver,'mock');
  const task=cp.receiveExternal(scope,owner,event,()=>true)!.task;
  assert.equal(cp.receiveExternal(scope,owner,event,()=>true)?.task.id,task.id);
  await complete(cp,driver,task.id);
  const visible=new Map<string,Reply>(),calls:Reply[]=[];
  const server=createServer(async(req,res)=>{
    const parts:Buffer[]=[];
    for await(const part of req)parts.push(Buffer.from(part));
    const reply=JSON.parse(Buffer.concat(parts).toString('utf8')) as Reply;
    calls.push(reply);
    if(!visible.has(reply.id)){
      visible.set(reply.id,reply);
      // The provider processed the reply, then the transport lost its acknowledgement.
      res.destroy();return;
    }
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({outcome:'sent',receipt:'provider-1'}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await new Promise<void>(done=>{server.close(()=>done());server.closeAllConnections();});});
  const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  const provider={async sendOnce(reply:Reply,signal:AbortSignal){
    const response=await fetch(origin,{method:'POST',body:JSON.stringify(reply),signal});
    return await response.json() as {outcome:'sent';receipt:string};
  }};
  let dispatcher=new ExternalDispatcher(ledger,scope,()=>true,provider);
  const now=Date.now();
  assert.equal(await dispatcher.deliverOne(now),'retry');
  assert.equal(await dispatcher.deliverOne(now),'idle');
  ledger.close();ledger=new Ledger(path);
  dispatcher=new ExternalDispatcher(ledger,scope,()=>true,provider);
  assert.equal(await dispatcher.deliverOne(now+10000),'sent');
  assert.equal(await dispatcher.deliverOne(now+20000),'idle');
  assert.equal(visible.size,1);assert.deepEqual(calls[0],calls[1]);
  assert.equal(calls[0].id,task.id+':terminal');assert.notEqual(calls[0].id,event.messageId);
  assert.equal(calls[0].destination.thread,'original');assert.doesNotMatch(calls[0].text,/private prompt/);
  assert.deepEqual(ledger.deliveryStatus(owner,task.id),{state:'sent',receipt:'provider-1',attempts:2});
});

test('未授权、其它租户以及普通预览请求不能发出外部回执',async t=>{
  const ledger=new Ledger(':memory:');t.after(()=>ledger.close());
  const driver=new MockDriver(),cp=new ControlPlane(ledger,driver,'mock');
  assert.equal(cp.receiveExternal(scope,owner,event,()=>false),undefined);
  assert.equal(cp.receiveExternal(scope,{...owner,tenant:'other'},event,()=>true),undefined);
  assert.throws(()=>cp.receive(owner,event),/外部消息/);
  const preview=cp.receive(owner,{...event,channel:'web',messageId:'preview'}).task;await complete(cp,driver,preview.id);
  const real=cp.receiveExternal(scope,owner,event,()=>true)!.task;await complete(cp,driver,real.id);
  let calls=0;
  const provider={async sendOnce(){calls++;return {outcome:'sent' as const,receipt:'x'};}};
  assert.equal(await new ExternalDispatcher(ledger,{...scope,tenant:'other'},()=>true,provider).deliverOne(),'idle');
  const blocked=new ExternalDispatcher(ledger,scope,()=>false,provider);
  assert.equal(await blocked.deliverOne(),'blocked');
  assert.equal(await blocked.deliverOne(),'idle');
  assert.equal(calls,0);
  assert.equal(ledger.deliveryStatus(owner,real.id)?.state,'blocked');
  assert.equal(ledger.deliveryStatus(owner,preview.id),undefined);
});

test('发送租约被接管后，旧执行器迟到的回执不能覆盖新记录',async t=>{
  const ledger=new Ledger(':memory:');t.after(()=>ledger.close());
  const driver=new MockDriver(),cp=new ControlPlane(ledger,driver,'mock');
  const task=cp.receiveExternal(scope,owner,event,()=>true)!.task;await complete(cp,driver,task.id);
  const now=Date.now(), first=ledger.claimDelivery(scope,now,1000,5)!;
  assert.equal(ledger.claimDelivery(scope,now+500,1000,5),undefined);
  const next=ledger.claimDelivery(scope,now+1001,1000,5)!;
  assert.equal(next.id,first.id);assert.notEqual(next.token,first.token);
  assert.equal(ledger.settleDelivery(next.id,next.token,{state:'sent',receipt:'accepted'}),true);
  assert.equal(ledger.settleDelivery(first.id,first.token,{state:'ready',dueAt:now+3000}),false);
  assert.equal(ledger.deliveryStatus(owner,task.id)?.receipt,'accepted');
});

test('反复丢响应只重试到上限，不把未确认当已发送',async t=>{
  const ledger=new Ledger(':memory:');t.after(()=>ledger.close());
  const driver=new MockDriver(),cp=new ControlPlane(ledger,driver,'mock');
  const task=cp.receiveExternal(scope,owner,event,()=>true)!.task;await complete(cp,driver,task.id);
  const dispatcher=new ExternalDispatcher(ledger,scope,()=>true,{async sendOnce(){throw new Error('unknown');}});
  const now=Date.now();
  for(let n=0;n<4;n++)assert.equal(await dispatcher.deliverOne(now+n*100000),'retry');
  assert.equal(await dispatcher.deliverOne(now+400000),'review');
  assert.equal(await dispatcher.deliverOne(now+500000),'idle');
  assert.deepEqual(ledger.deliveryStatus(owner,task.id),{state:'review',receipt:null,attempts:5});
});

test('dispatcher waits for async claim, authorization and settlement before reporting delivery',async()=>{
  type Outbox=import('../../../packages/channels/src/index.ts').Outbox;
  type Claim=import('../../../packages/channels/src/index.ts').DeliveryClaim;
  type Settlement=import('../../../packages/channels/src/index.ts').DeliverySettlement;
  const create=<T>()=>{
    let done!:(value:T)=>void;
    const promise=new Promise<T>(resolve=>{done=resolve;});
    return {promise,done};
  };
  const claim=create<Claim>(),auth=create<boolean>(),enteredAuth=create<void>();
  const settled=create<boolean>(),enteredSettle=create<Settlement>();
  const outbox:Outbox={
    claimDelivery:()=>claim.promise,
    settleDelivery:(_id,_token,result)=>{enteredSettle.done(result);return settled.promise;},
  };
  const scope={tenant:'test',channel:'slack',installation:'test'} as const;
  let sent=0,finished=false;
  const dispatcher=new ExternalDispatcher(outbox,scope,()=>{
    enteredAuth.done();return auth.promise;
  },{sendOnce:async()=>{sent++;return {outcome:'sent',receipt:'fixture'};}});
  const work=dispatcher.deliverOne().then(result=>{finished=true;return result;});
  assert.equal(sent,0);
  claim.done({...scope,id:'test-id',token:'token',taskId:'task',actor:'owner',thread:'thread',taskState:'succeeded',attempts:1});
  await enteredAuth.promise;
  assert.equal(sent,0);
  auth.done(true);
  assert.deepEqual(await enteredSettle.promise,{state:'sent',receipt:'fixture'});
  assert.equal(sent,1);
  assert.equal(finished,false);
  settled.done(false);
  assert.equal(await work,'idle'); // A stale claim cannot be reported as a settled delivery.
});

test('delivery retries stop after a stored provider idempotency window, even after restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-retry-window-')),path=join(dir,'outbox.sqlite');
  let ledger=new Ledger(path);
  t.after(async()=>{ledger.close();await rm(dir,{recursive:true,force:true});});
  const driver=new MockDriver(),api=new ControlPlane(ledger,driver,'mock');
  const {task}=api.receiveExternal(scope,owner,event,()=>true)!;
  await complete(api,driver,task.id);
  let attempts=0;
  const provider={retryWindowMs:3_600_000,async sendOnce(){
    attempts++;throw Error('provider accepted but response was lost');
  }};
  const t0=Date.now()+100;
  assert.equal(await new ExternalDispatcher(ledger,scope,()=>true,provider).deliverOne(t0),'retry');
  assert.equal(attempts,1);
  ledger.close();ledger=new Ledger(path);
  assert.equal(await new ExternalDispatcher(ledger,scope,()=>true,provider).deliverOne(t0+3_600_000-1000),'review');
  assert.equal(attempts,1);
  assert.equal(ledger.deliveryStatus(owner,task.id)?.state,'review');
});
