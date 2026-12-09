import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {ExternalDispatcher,type Reply} from '../../../packages/channels/src/index.ts';
import {mockSlackReply,mockTelegramReply} from '../../helpers/channels/thread-reply.ts';
import {Ledger} from '../../helpers/server/data/index.ts';
import {MockDriver} from '../../helpers/agent-drivers/in-memory-driver.ts';
import {ControlPlane} from '../../helpers/server/legacy-preview/control-plane.ts';

const owner={tenant:'fixture',actor:'owner'};
const slack={tenant:owner.tenant,installation:'sandbox-slack',channel:'slack'} as const;
const telegram={tenant:owner.tenant,installation:'sandbox-telegram',channel:'telegram'} as const;
const ts='1700000000.000001',threadSlack='CDEMO:'+ts,threadTelegram='-1000712345:42:81';
const makeReply=(scope:typeof slack|typeof telegram,thread:string)=>{
  const id=randomUUID();
  return {id:id+':terminal',destination:{channel:scope.channel,installation:scope.installation,thread},
    text:'Rundo 任务 '+id+'：已完成。'} satisfies Reply;
};
const signal=AbortSignal.timeout(3000);
test('Mock Slack and Telegram confirmations must prove the original destination and status-only payload',async()=>{
  let requested=0;
  const adapter=mockSlackReply(slack,async(path,body)=>{
    requested++;
    assert.equal(path,'/api/chat.postMessage');
    assert.equal(body.channel,'CDEMO');
    assert.equal(body.thread_ts,ts);
    assert.equal(body.mrkdwn,false);
    return {ok:true,channel:body.channel,ts:'1700000001.000002',message:{thread_ts:ts}};
  });
  const reply=makeReply(slack,threadSlack);
  assert.deepEqual(await adapter.sendOnce(reply,signal),{outcome:'sent',receipt:'CDEMO:1700000001.000002'});
  await assert.rejects(adapter.sendOnce({...reply,text:'not status'},signal),/固定任务状态/);
  await assert.rejects(adapter.sendOnce({...reply,destination:{...reply.destination,installation:'forged'}},signal),/授权/);
  assert.equal(requested,1);
  const tg=makeReply(telegram,threadTelegram);
  const result={message_id:82,chat:{id:-1000712345},message_thread_id:42,reply_to_message:{message_id:81}};
  const valid=mockTelegramReply(telegram,async(method,body)=>{
    assert.equal(method,'sendMessage');
    assert.equal(body.message_thread_id,42);
    assert.deepEqual(body.reply_parameters,{message_id:81,allow_sending_without_reply:false});
    return {ok:true,result};
  });
  assert.deepEqual(await valid.sendOnce(tg,signal),{outcome:'sent',receipt:'-1000712345:82'});
  for(const modified of [{...result,message_thread_id:43},{...result,chat:{id:123}},{...result,reply_to_message:{message_id:80}}]){
    const wrong=mockTelegramReply(telegram,async()=>({ok:true,result:modified}));
    await assert.rejects(wrong.sendOnce(tg,signal),/未确认原话题/);
  }
});

test('for an ambiguous Mock reply, loss does not retry and expired claims survive restart into review',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-one-shot-'));
  const path=join(dir,'fixture.sqlite');
  let ledger=new Ledger(path);
  t.after(async()=>{ledger.close();await rm(dir,{recursive:true,force:true});});
  const driver=new MockDriver(),plane=new ControlPlane(ledger,driver,'mock');
  const finish=async()=>{
    const {task}=plane.receiveExternal(slack,owner,{channel:'slack',installation:slack.installation,thread:threadSlack,
      messageId:randomUUID(),text:'private fixture prompt'},()=>true)!;
    const running=await plane.tick(owner,task.id);
    driver.finish(running!.externalId!);
    assert.equal((await plane.tick(owner,task.id))?.state,'succeeded');
    return task.id;
  };
  const id=await finish();
  let sent=0;
  const adapter=mockSlackReply(slack,async()=>{
    sent++;throw Error('synthetic accepted but disconnected');
  });
  const t0=Date.now();
  assert.equal(await new ExternalDispatcher(ledger,slack,()=>true,adapter).deliverOne(t0),'review');
  assert.deepEqual(ledger.deliveryStatus(owner,id),{state:'review',attempts:1,receipt:null});
  const lost=await finish(),saved=ledger.claimDelivery(slack,t0+50,1000,1)!;
  assert.equal(saved.id,lost+':terminal');
  ledger.close();ledger=new Ledger(path);
  assert.equal(await new ExternalDispatcher(ledger,slack,()=>true,adapter).deliverOne(t0+1100),'idle');
  assert.deepEqual(ledger.deliveryStatus(owner,lost),{state:'review',attempts:1,receipt:null});
  assert.equal(ledger.settleDelivery(saved.id,saved.token,{state:'sent',receipt:'late'}),false);
  assert.equal(sent,1);
});
