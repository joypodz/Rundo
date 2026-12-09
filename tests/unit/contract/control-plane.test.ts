import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Ledger } from '../../helpers/server/data/index.ts';
import { MockDriver } from '../../helpers/agent-drivers/in-memory-driver.ts';
import { ControlPlane } from '../../helpers/server/legacy-preview/control-plane.ts';
import { makeApp } from '../../helpers/server/legacy-preview/app.ts';
import { TunnelPacket, SessionOperation } from '../../../packages/protocol/src/index.ts';

const owner={tenant:'team',actor:'owner'};
const event={channel:'web',installation:'preview',thread:'original',messageId:'one',text:'implement a demo'};

test('重投仅接单一次，完成回执只进原线程且不能跨用户访问',async t=>{
  const ledger=new Ledger(':memory:');t.after(()=>ledger.close());
  const driver=new MockDriver(), cp=new ControlPlane(ledger,driver,'mock');
  const app=makeApp(cp,req=>req.headers.get('authorization')==='allowed'?owner:undefined);
  const post=(body:unknown)=>app.request('/v1/tasks',{method:'POST',headers:{authorization:'allowed','content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await app.request('/v1/tasks/nope')).status,401);
  const first=await post(event);assert.equal(first.status,201);
  const initial=await first.json() as {task:{id:string}};
  const again=await post(event);assert.equal(again.status,200);
  const replay=await again.json() as {task:{id:string}};
  assert.equal(replay.task.id,initial.task.id);
  assert.equal((await post({...event,text:'different'})).status,409);
  assert.equal(ledger.get({tenant:'another',actor:'owner'},initial.task.id),undefined);
  assert.equal(ledger.get({tenant:'team',actor:'another'},initial.task.id),undefined);
  const started=await cp.tick(owner,initial.task.id);
  driver.finish(started!.externalId!);
  assert.equal((await cp.tick(owner,initial.task.id))?.state,'succeeded');
  await cp.tick(owner,initial.task.id);
  assert.deepEqual(ledger.receipts(owner).map(x=>[x.id,x.thread]),[[initial.task.id+':terminal','original']]);
});

test('远端接单丢响应后重启可查原执行，不会新建执行；取消必须确认',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-ledger-'));const path=join(dir,'ledger.sqlite');
  let now=Date.now(),ledger=new Ledger(path,()=>now);t.after(async()=>{ledger.close();await rm(dir,{recursive:true,force:true});});
  const driver=new MockDriver();driver.loseStartReply=true;
  let cp=new ControlPlane(ledger,driver,'mock');
  const {task}=cp.receive(owner,event);
  assert.equal((await cp.tick(owner,task.id))?.state,'submitting');
  ledger.close();ledger=new Ledger(path,()=>now);cp=new ControlPlane(ledger,driver,'mock');
  now+=1000;
  assert.equal((await cp.tick(owner,task.id))?.state,'running');
  assert.equal(driver.starts,1);
  const pending=await cp.cancel(owner,task.id);assert.equal(pending?.state,'cancel_requested');
  driver.finish(pending!.externalId!,'cancelled');
  assert.equal((await cp.tick(owner,task.id))?.state,'cancelled');
});

test('规格里的动作必须通过运行时校验，拒绝凭据、任意目录及无限等待',()=>{
  assert.equal(TunnelPacket.safeParse({v:99,type:'cancel',runId:'x',seq:1}).success,false);
  assert.equal(TunnelPacket.safeParse({v:1,type:'dispatch',runId:'x',seq:1,agentId:'mock',workspaceId:'safe',prompt:'x',cwd:'/'}).success,false);
  assert.equal(SessionOperation.safeParse({op:'await',runIds:['x'],seconds:86400}).success,false);
});

test('无法查明远端接单结果时，即使再次轮询也不盲目重派',async t=>{
  const ledger=new Ledger(':memory:');t.after(()=>ledger.close());
  const driver=new MockDriver();driver.loseStartReply=true;driver.lookup=async()=>undefined;
  const cp=new ControlPlane(ledger,driver,'mock');
  const {task}=cp.receive(owner,event);
  assert.equal((await cp.tick(owner,task.id))?.state,'submitting');
  for(let n=0;n<3;n++)assert.equal((await cp.tick(owner,task.id))?.state,'submitting');
  assert.equal(driver.starts,1);
  assert.equal(ledger.receipts(owner,'accepted').length,1);
  assert.equal(ledger.receipts(owner).length,0);
});

test('排队时取消不会启动 Provider；取消请求发出后若执行先成功，不能误报已取消',async t=>{
  const ledger=new Ledger(':memory:');t.after(()=>ledger.close());
  const driver=new MockDriver(), cp=new ControlPlane(ledger,driver,'mock');
  const queued=cp.receive(owner,event).task;
  assert.equal((await cp.cancel(owner,queued.id))?.state,'cancelled');
  await cp.tick(owner,queued.id);
  assert.equal(driver.starts,0);
  const next=cp.receive(owner,{...event,messageId:'two'}).task;
  const started=await cp.tick(owner,next.id);
  assert.equal((await cp.cancel(owner,next.id))?.state,'cancel_requested');
  driver.finish(started!.externalId!);
  assert.equal((await cp.tick(owner,next.id))?.state,'succeeded');
  assert.deepEqual(ledger.receipts(owner).map(x=>x.state),['cancelled','succeeded']);
});

test('审批绑定任务与操作者，账本重开后只放行一次',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-approval-'));const path=join(dir,'ledger.sqlite');
  let ledger=new Ledger(path);t.after(async()=>{ledger.close();await rm(dir,{recursive:true,force:true});});
  const driver=new MockDriver();
  let cp=new ControlPlane(ledger,driver,'mock',()=>60000);
  const {task}=cp.receive(owner,event);
  assert.equal(task.approval?.state,'pending');
  assert.equal((await cp.tick(owner,task.id))?.state,'queued');
  assert.equal(driver.starts,0);
  const data={approvalId:task.approval!.id,actionDigest:task.approval!.actionDigest,decision:'approve'};
  assert.equal(cp.approve({...owner,actor:'other'},task.id,data),undefined);
  const other=cp.receive(owner,{...event,messageId:'other'}).task;
  assert.throws(()=>cp.approve(owner,other.id,data),/审批/);
  assert.throws(()=>cp.approve(owner,task.id,{...data,actionDigest:'0'.repeat(64)}),/审批/);
  ledger.close();ledger=new Ledger(path);cp=new ControlPlane(ledger,driver,'mock',()=>60000);
  assert.equal(cp.approve(owner,task.id,data)?.approval?.state,'approved');
  assert.equal(cp.approve(owner,task.id,data)?.approval?.state,'approved');
  assert.throws(()=>cp.approve(owner,task.id,{...data,decision:'reject'}),/审批/);
  await Promise.all([cp.tick(owner,task.id),cp.tick(owner,task.id)]);
  assert.equal(driver.starts,1);
});

test('拒绝或逾期的审批不执行，只存一条终态回执',async t=>{
  const ledger=new Ledger(':memory:');t.after(()=>ledger.close());
  const driver=new MockDriver(),cp=new ControlPlane(ledger,driver,'mock',()=>60000);
  const first=cp.receive(owner,event).task;
  const reject={approvalId:first.approval!.id,actionDigest:first.approval!.actionDigest,decision:'reject'};
  assert.equal(cp.approve(owner,first.id,reject)?.state,'cancelled');
  cp.approve(owner,first.id,reject);
  const second=cp.receive(owner,{...event,messageId:'two'}).task;
  assert.equal(ledger.expireApproval(owner,second.id,second.approval!.expiresAt),true);
  assert.throws(()=>cp.approve(owner,second.id,{approvalId:second.approval!.id,actionDigest:second.approval!.actionDigest,decision:'approve'}),/过期/);
  await cp.tick(owner,first.id);await cp.tick(owner,second.id);
  assert.equal(driver.starts,0);
  assert.equal(ledger.receipts(owner).length,2);
});

test('background recovery backs off without losing the original attempt across restarts',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-poll-delay-')),path=join(dir,'ledger.sqlite');
  let now=1000,ledger=new Ledger(path,()=>now);
  t.after(async()=>{ledger.close();await rm(dir,{recursive:true,force:true});});
  const driver=new MockDriver();driver.loseStartReply=true;
  const originalLookup=driver.lookup.bind(driver);
  let recover=false;
  driver.lookup=key=>recover?originalLookup(key):Promise.resolve(undefined);
  let plane=new ControlPlane(ledger,driver,'mock');
  const {task}=plane.receive(owner,event);
  assert.equal((await plane.tick(owner,task.id))?.state,'submitting');
  assert.equal(driver.starts,1);
  assert.equal(ledger.runnable('').length,0);
  ledger.close();ledger=new Ledger(path,()=>now);plane=new ControlPlane(ledger,driver,'mock');
  now=1999;assert.equal(ledger.runnable('').length,0);
  now=2000;assert.equal(ledger.runnable('').length,1);
  await plane.tick(owner,task.id);
  now=3999;assert.equal(ledger.runnable('').length,0);
  now=4000;assert.equal(ledger.runnable('').length,1);
  recover=true;
  assert.equal((await plane.tick(owner,task.id))?.state,'running');
  assert.equal(ledger.runnable('').length,1);
  assert.equal(driver.starts,1);
});

test('execution watchdog survives restart, fences repeated cancels and admits one due read',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-watchdog-')),path=join(dir,'ledger.sqlite');
  let now=1000,ledger=new Ledger(path,()=>now);
  t.after(async()=>{ledger.close();await rm(dir,{recursive:true,force:true});});
  const driver=new MockDriver();
  let cp=new ControlPlane(ledger,driver,'mock');
  const {task}=cp.receive(owner,event);
  const started=await cp.tick(owner,task.id);
  let polls=0,cancels=0;
  const original=driver.getStatus.bind(driver);
  driver.getStatus=async()=>{polls++;throw new Error('synthetic polling error');};
  driver.requestCancel=async()=>{cancels++;};
  for(const timestamp of [1000,2000,4000,8000]){
    now=timestamp;
    assert.equal((await cp.tick(owner,task.id))?.state,'running');
  }
  assert.equal(polls,4);
  assert.deepEqual(ledger.get(owner,task.id)?.recovery,{pausedUntil:128000});
  ledger.close();ledger=new Ledger(path,()=>now);cp=new ControlPlane(ledger,driver,'mock');
  assert.equal((await cp.cancel(owner,task.id))?.state,'cancel_requested');
  assert.equal((await cp.cancel(owner,task.id))?.state,'cancel_requested');
  assert.equal(cancels,0);
  assert.equal(polls,4);
  assert.equal(ledger.receipts(owner).length,0);
  now=127999;assert.equal(ledger.runnable('').length,0);
  now=128000;assert.equal(ledger.runnable('').length,1);
  assert.equal(ledger.claimRecoveryProbe({...owner,actor:'other'},task.id),false);
  let entered!:()=>void,release!:()=>void;
  const entry=new Promise<void>(resolve=>{entered=resolve;});
  const gate=new Promise<void>(resolve=>{release=resolve;});
  driver.getStatus=async id=>{polls++;entered();await gate;return original(id);};
  const check=cp.tick(owner,task.id);
  await entry;
  const competing=new Ledger(path,()=>now);
  try{
    assert.equal(competing.claimRecoveryProbe(owner,task.id),false);
    assert.deepEqual(competing.get(owner,task.id)?.recovery,{pausedUntil:143000});
  }finally{competing.close();release();}
  assert.equal((await check)?.state,'cancel_requested');
  assert.equal(polls,5);
  assert.equal(cancels,1);
  assert.equal(ledger.get(owner,task.id)?.recovery,undefined);
  driver.finish(started!.externalId!,'cancelled');
  assert.equal((await cp.tick(owner,task.id))?.state,'cancelled');
  assert.equal(driver.starts,1);
});
