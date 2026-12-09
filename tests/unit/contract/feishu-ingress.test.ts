import assert from 'node:assert/strict';
import {createCipheriv,createHash,randomBytes} from 'node:crypto';
import test from 'node:test';
import {feishuIngress} from '../../../packages/channels/src/ingress/feishu.ts';
import {Ledger} from '../../helpers/server/data/index.ts';
import {MockDriver} from '../../helpers/agent-drivers/in-memory-driver.ts';
import {ControlPlane} from '../../helpers/server/legacy-preview/control-plane.ts';

const key=randomBytes(32).toString('hex'),token=randomBytes(32).toString('hex');
const clock=Date.UTC(2026,0,1),time=String(clock/1000),nonce='sample_nonce';
const scope={tenant:'tenant',channel:'feishu',installation:'feishu-fixture'} as const;
const actor={tenant:'tenant',actor:'operator'};
const receive=feishuIngress({encryptKey:key,verificationToken:token,scope,appId:'cli_123',tenantKey:'t123',botOpenId:'ou_bot',
  findActor:uid=>uid==='ou_user'?actor:undefined,acceptsChat:chat=>chat==='oc_group'},()=>clock);
const fixture={schema:'2.0',header:{event_id:'event_01',event_type:'im.message.receive_v1',app_id:'cli_123',
  tenant_key:'t123',token},event:{
    sender:{sender_type:'user',sender_id:{open_id:'ou_user'}},
    message:{message_id:'om_own',chat_id:'oc_group',chat_type:'group',root_id:'om_root',parent_id:'om_prev',
      message_type:'text',content:JSON.stringify({text:'@_user_1 合成文本'}),mentions:[{key:'@_user_1',id:{open_id:'ou_bot'}}]},
  }};
function body(payload:object){
  const iv=randomBytes(16);
  const cipher=createCipheriv('aes-256-cbc',createHash('sha256').update(key).digest(),iv);
  return Buffer.from(JSON.stringify({encrypt:Buffer.concat([iv,cipher.update(JSON.stringify(payload)),cipher.final()]).toString('base64')}));
}
const signature=(raw:Uint8Array,ts=time)=>createHash('sha256').update(ts+nonce+key).update(raw).digest('hex');
const parse=(payload:object,ts=time)=>{const raw=body(payload);return receive(raw,ts,nonce,signature(raw,ts));};

test('Feishu ingress authenticates encrypted events and verifies scope and sender before use',()=>{
  const raw=body(fixture);
  assert.equal(receive(Buffer.concat([raw,Buffer.from(' ')]),time,nonce,signature(raw)).kind,'unauthenticated');
  assert.equal(parse(fixture,String(Number(time)-301)).kind,'unauthenticated');
  assert.equal(parse({...fixture,header:{...fixture.header,token:'wrong'}}).kind,'unauthenticated');
  assert.equal(parse({...fixture,header:{...fixture.header,app_id:'cli_other'}}).kind,'unauthenticated');
  assert.equal(parse({...fixture,header:{...fixture.header,tenant_key:'other'}}).kind,'unauthenticated');
  assert.equal(parse({...fixture,event:{...fixture.event,sender:{...fixture.event.sender,sender_type:'app'}}}).kind,'ignored');
  assert.equal(parse({...fixture,event:{...fixture.event,message:{...fixture.event.message,mentions:[]}}}).kind,'ignored');
  assert.equal(parse({...fixture,event:{...fixture.event,message:{...fixture.event.message,root_id:undefined}}}).kind,'invalid');
  const plaintext=Buffer.from(JSON.stringify(fixture));
  assert.equal(receive(plaintext,time,nonce,signature(plaintext)).kind,'invalid');
  assert.deepEqual(parse({type:'url_verification',token,challenge:'synthetic'}),{kind:'challenge',challenge:'synthetic'});
});

test('Feishu delivery retries cannot redirect a task away from its original thread',async t=>{
  const ledger=new Ledger(':memory:'),driver=new MockDriver(),plane=new ControlPlane(ledger,driver,'mock');
  t.after(()=>ledger.close());
  const item=parse(fixture);
  if(item.kind!=='accepted')throw Error('missing fixture');
  assert.equal(item.event.thread,'oc_group:om_root');
  assert.equal(item.event.text,'合成文本');
  const intake=()=>plane.receiveExternal(item.scope,item.actor,item.event,()=>true)!;
  const {task}=intake();
  assert.deepEqual(intake(),{task,duplicate:true});
  await plane.tick(actor,task.id);
  const started=plane.get(actor,task.id)!;
  driver.finish(started.externalId!);
  await plane.tick(actor,task.id);
  assert.equal(ledger.claimDelivery(scope,Date.now(),5000,2)?.thread,'oc_group:om_root');
});
