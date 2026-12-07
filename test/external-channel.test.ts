import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/storage/sqlite-store.ts';
import { ExternalChannel, type Reply } from '../src/channels/external-channel.ts';

const scope={channel:'github' as const,account:'installation-1'};
const route={...scope,conversation:'repository-5',thread:'issue-17',sender:'member-44'};
const event={route,messageId:'incoming-delivery-42',text:'模拟测试任务'};
const complete=(db:Store,id:string)=>{
  const job=db.claim(10000)!;
  assert.equal(job.id,id);
  db.finish(id,job.token!,'succeeded',{summary:'private execution detail',verification:'Mock'},null);
};

test('外部服务成功接受后响应丢失：重启重试相同出站 ID，原线程只出现一条回执',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-external-'));
  const path=join(dir,'rundo.sqlite');
  let db=new Store(path);
  t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
  const replies=new Map<string,Reply>(), calls:Reply[]=[];
  const provider={async sendOnce(reply:Reply){
    calls.push(reply);
    if(!replies.has(reply.id)){
      replies.set(reply.id,reply);
      throw new Error('服务已收件，但响应丢失');
    }
    return {status:'sent' as const,receipt:'provider-comment-1'};
  }};
  const policy={accept:()=>true,deliver:()=>true};
  let channel=new ExternalChannel(db,scope,policy,provider);
  const {task}=channel.receiveVerified(event)!;
  assert.equal(channel.receiveVerified(event)?.task.id,task.id);
  assert.throws(()=>channel.receiveVerified({...event,route:{...route,thread:'issue-18'}}),/消息 ID/);
  complete(db,task.id);
  const now=Date.now();
  assert.equal(await channel.deliverOne(now),'retry');
  assert.equal(await channel.deliverOne(now),'idle');
  db.close();db=new Store(path);
  channel=new ExternalChannel(db,scope,policy,provider);
  assert.equal(await channel.deliverOne(now+60_000),'sent');
  assert.equal(await channel.deliverOne(now+120_000),'idle');
  assert.equal(replies.size,1);
  assert.equal(calls.length,2);
  assert.deepEqual(calls[0],calls[1]);
  assert.notEqual(calls[0].id,event.messageId);
  assert.equal(calls[0].id,task.id+':terminal');
  assert.deepEqual(calls[0].destination,{...scope,conversation:route.conversation,thread:route.thread});
  assert.doesNotMatch(calls[0].text,/private execution detail|模拟测试任务/);
  assert.deepEqual(db.db.prepare('SELECT state,receipt FROM external_outbox').all().map(x=>[x.state,x.receipt]),[['sent','provider-comment-1']]);
});

test('未获授权不能接单；撤销目的地授权后不发送，其他账号不能领取',async t=>{
  const db=new Store(':memory:');t.after(()=>db.close());
  let allowed=false, sends=0;
  const provider={async sendOnce(){sends++;return {status:'sent' as const,receipt:'x'};}};
  const policy={accept:()=>allowed,deliver:()=>allowed};
  const channel=new ExternalChannel(db,scope,policy,provider);
  assert.equal(channel.receiveVerified(event),undefined);
  allowed=true;
  const {task}=channel.receiveVerified(event)!;
  complete(db,task.id);
  const other=new ExternalChannel(db,{...scope,account:'different-installation'},policy,provider);
  assert.equal(await other.deliverOne(),'idle');
  allowed=false;
  assert.equal(await channel.deliverOne(),'blocked');
  assert.equal(sends,0);
  assert.equal(await channel.deliverOne(),'idle');
});

test('租约到期可接手，旧发送者迟到返回不能覆盖已落库回执',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-external-lease-'));
  const path=join(dir,'rundo.sqlite'), db=new Store(path), restarted=new Store(path);
  t.after(async()=>{db.close();restarted.close();await rm(dir,{recursive:true,force:true});});
  const policy={accept:()=>true,deliver:()=>true};
  const visible=new Set<string>();
  let release!:()=>void;
  const late=new Promise<void>(resolve=>{release=resolve;});
  const first=new ExternalChannel(db,scope,policy,{async sendOnce(reply){
    visible.add(reply.id);await late;return {status:'gone'};
  }});
  const next=new ExternalChannel(restarted,scope,policy,{async sendOnce(reply){
    assert.ok(visible.has(reply.id));return {status:'sent',receipt:'reconciled-existing-reply'};
  }});
  const {task}=first.receiveVerified(event)!;
  complete(db,task.id);
  const now=Date.now(), firstSend=first.deliverOne(now);
  try{
    assert.equal(await next.deliverOne(now+1000),'idle');
    assert.equal(await next.deliverOne(now+31_000),'sent');
  }finally{release();await firstSend;}
  assert.equal(await firstSend,'idle');
  assert.equal(visible.size,1);
  assert.equal(restarted.db.prepare('SELECT receipt FROM external_outbox').get()?.receipt,'reconciled-existing-reply');
});
