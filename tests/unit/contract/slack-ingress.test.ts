import assert from 'node:assert/strict';
import {createHmac,randomBytes} from 'node:crypto';
import test from 'node:test';
import {slackIngress} from '../../../packages/channels/src/ingress/slack.ts';
import {Ledger} from '../../helpers/server/data/index.ts';
import {MockDriver} from '../../helpers/agent-drivers/in-memory-driver.ts';
import {ControlPlane} from '../../helpers/server/legacy-preview/control-plane.ts';

const secret=randomBytes(32).toString('hex'),clock=Date.UTC(2026,0,1),time=String(clock/1000);
const scope={tenant:'tenant',channel:'slack',installation:'slack-fixture'} as const;
const actor={tenant:scope.tenant,actor:'operator'};
const decode=slackIngress({signingSecret:secret,scope,teamId:'T123',appId:'A123',botUser:'U999',
  findActor:user=>user==='U123'?actor:user==='U456'?{...actor,tenant:'foreign'}:undefined,
  acceptsChannel:channel=>channel==='C123'},()=>clock);
const message={type:'event_callback',team_id:'T123',api_app_id:'A123',event_id:'Ev123',
  event:{type:'app_mention',user:'U123',channel:'C123',ts:'1767225600.000099',thread_ts:'1767225591.000001',
    text:'<@U999> synthetic text'}};
const bytes=(value:object)=>Buffer.from(JSON.stringify(value));
const sign=(raw:Uint8Array,ts=time)=>'v0='+createHmac('sha256',secret).update('v0:'+ts+':').update(raw).digest('hex');
const parse=(value:object,ts=time)=>{const raw=bytes(value);return decode(raw,ts,sign(raw,ts));};

test('Slack ingress verifies raw bytes and accepts only a configured signed mention',()=>{
  assert.equal(decode(bytes(message),time,sign(Buffer.from(JSON.stringify(message)+' '))).kind,'unauthenticated');
  assert.equal(parse(message,String(Number(time)-301)).kind,'unauthenticated');
  assert.equal(parse(message,String(Number(time)+301)).kind,'unauthenticated');
  assert.equal(parse({...message,team_id:'T456'}).kind,'unauthenticated');
  assert.equal(parse({...message,api_app_id:'A456'}).kind,'unauthenticated');
  for(const changed of [
    {type:'message'},{subtype:'message_changed'},{bot_id:'B123'},{user:'U456'},{user:'U000'},
    {channel:'C456'},{text:'plain message'},{text:'<@U111> another bot'},
  ])assert.equal(parse({...message,event:{...message.event,...changed}}).kind,'ignored');
  assert.deepEqual(parse({type:'url_verification',challenge:'synthetic'}),{kind:'challenge',challenge:'synthetic'});
  const utf8=Buffer.from([0xff]);assert.equal(decode(utf8,time,sign(utf8)).kind,'invalid');
});

test('signed Slack retries keep the original thread and do not dispatch twice',async t=>{
  const ledger=new Ledger(':memory:'),driver=new MockDriver(),plane=new ControlPlane(ledger,driver,'mock');
  t.after(()=>ledger.close());
  const parsed=parse(message);
  if(parsed.kind!=='accepted')throw Error('missing accepted fixture');
  assert.equal(parsed.event.thread,'C123:1767225591.000001');
  assert.equal(parsed.event.text,'synthetic text');
  const ingress=()=>plane.receiveExternal(parsed.scope,parsed.actor,parsed.event,()=>true)!;
  const item=ingress();assert.equal(ingress().task.id,item.task.id);
  await plane.tick(actor,item.task.id);
  await plane.tick(actor,item.task.id);
  assert.equal(driver.starts,1);
});
