import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import test from 'node:test';
import {telegramIngress} from '../../../packages/channels/src/ingress/telegram.ts';
import {formatStatusReply} from '../../../packages/channels/src/delivery/reply-format.ts';
import {Ledger} from '../../helpers/server/data/index.ts';
import {ControlPlane} from '../../helpers/server/legacy-preview/control-plane.ts';
import {MockDriver} from '../../helpers/agent-drivers/in-memory-driver.ts';

const owner={tenant:'fixture',actor:'owner'},secret=randomBytes(32).toString('hex');
const scope={tenant:owner.tenant,channel:'telegram',installation:'telegram-fixture'} as const;
const receive=telegramIngress({webhookSecret:secret,botUsername:'RundoFixtureBot',scope,
  findActor:id=>id==='12345'?owner:undefined,acceptsChat:(id,topic)=>id==='-1004321'&&(topic==='7'||topic==='8')});
const chat={id:-1004321,type:'supergroup'};
const prefix='/rundo@RundoFixtureBot';
const payload={update_id:254,message:{
  message_id:92,chat,message_thread_id:7,from:{id:12345,is_bot:false},text:prefix+' something synthetic',
  entities:[{type:'bot_command',offset:0,length:prefix.length}],
  reply_to_message:{message_id:88,chat,message_thread_id:7},
}};
const parse=(value:unknown,key=secret)=>receive(new TextEncoder().encode(JSON.stringify(value)),key);

test('Telegram accepts only authenticated explicit commands from the delegated chat and topic',()=>{
  const swap=(message:object)=>({...payload,message:{...payload.message,...message}});
  assert.equal(parse(payload,'bad-token').kind,'unauthenticated');
  assert.equal(parse(payload,secret+','+secret).kind,'unauthenticated');
  assert.equal(parse({update_id:254,edited_message:payload.message}).kind,'ignored');
  for(const candidate of [
    swap({from:{id:12345,is_bot:true}}),swap({from:{id:77777,is_bot:false}}),swap({sender_chat:chat}),
    swap({chat:{id:-900,type:'supergroup'}}),swap({direct_messages_topic:{topic_id:7}}),
    swap({entities:[]}),swap({text:'/rundo something'}),
    swap({text:prefix+'x not a command'}),swap({reply_to_message:{message_id:88,chat,message_thread_id:8}}),
  ])assert.equal(parse(candidate).kind,'ignored');
  const approved=parse(payload);
  assert.deepEqual(approved,{kind:'accepted',scope,actor:owner,event:{channel:'telegram',installation:'telegram-fixture',
    thread:'-1004321:7:88',messageId:'254',text:'something synthetic'}});
});

test('Telegram retry uses one durable task; its update cannot be moved to another topic',async t=>{
  const ledger=new Ledger(':memory:');t.after(()=>ledger.close());
  const driver=new MockDriver(),plane=new ControlPlane(ledger,driver,'mock');
  const item=parse(payload);if(item.kind!=='accepted')throw Error('fixture invalid');
  const one=plane.receiveExternal(item.scope,item.actor,item.event,()=>true)!;
  assert.equal(plane.receiveExternal(item.scope,item.actor,item.event,()=>true)?.task.id,one.task.id);
  assert.throws(()=>plane.receiveExternal(item.scope,item.actor,{...item.event,thread:'-1004321:8:88'},()=>true),/已绑定其他话题/);
  await plane.tick(owner,one.task.id);
  driver.finish((await plane.get(owner,one.task.id))!.externalId!);
  await plane.tick(owner,one.task.id);
  const delivery=ledger.claimDelivery(scope,Date.now()+100,1000,2);
  assert.ok(delivery);
  const reply=formatStatusReply(delivery);
  assert.deepEqual(reply,{provider:'telegram',method:'sendMessage',body:{
    chat_id:-1004321,message_thread_id:7,text:'Rundo 任务 '+one.task.id+'：已完成。',
    reply_parameters:{message_id:88,allow_sending_without_reply:false},
  },deduplicationWindowMs:0});
  assert.doesNotMatch(JSON.stringify(reply),/something synthetic/);
  assert.throws(()=>formatStatusReply({...delivery,thread:'-1004321:7:0'}),/原话题或回复目标无效/);
});
