import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import test from 'node:test';
import {AcpV2FollowUpGate} from '../packages/agent-drivers/src/acp-v2-follow-up-gate.ts';
import {JsonLineRpc} from '../packages/agent-drivers/src/json-line-rpc.ts';

const scope={sessionId:'synthetic-session',epoch:12};
const gate=()=>new AcpV2FollowUpGate(scope,{messageId:'insert-1',seq:10},true);
const item=(key:string,mode:'steer'|'queue'='queue',text='synthetic follow-up '+key)=>({key,mode,text});
type Foreground='running'|'idle'|'requires_action'|'unknown';
const update=(seq:number,foreground:Foreground,stopReason?:string)=>({...scope,seq,foreground,stopReason});

test('queued follow-ups cannot be issued on prompt insertion, old idle, or mismatched wire scope',()=>{
  assert.throws(()=>new AcpV2FollowUpGate(scope,{messageId:'insert-1',seq:10},false),/scope/);
  const g=gate();
  assert.equal(g.offer(item('first')),'queued');assert.equal(g.offer(item('second')),'queued');
  assert.equal(g.take(),undefined);
  assert.equal(g.observe({...update(41,'running'),epoch:9}),false);
  assert.equal(g.observe({...update(42,'running'),sessionId:'other-session'}),false);
  assert.equal(g.observe(update(11,'idle','end_turn')),true);
  assert.equal(g.take(),undefined);
  assert.equal(g.observe(update(12,'requires_action')),true);
  assert.equal(g.take(),undefined);
  assert.equal(g.observe(update(13,'running')),true);
  assert.equal(g.observe(update(11,'idle','end_turn')),false);
  assert.equal(g.take(),undefined);
  g.observe(update(14,'idle','end_turn'));
  assert.deepEqual(g.take(),{kind:'next-prompt',...scope,receiptKey:'first',items:[item('first'),item('second')]});
  assert.equal(g.take(),undefined);
  assert.equal(g.inserted({...scope,epoch:9,receiptKey:'first',messageId:'insert-2',seq:15}),false);
  assert.equal(g.inserted({...scope,receiptKey:'other',messageId:'insert-2',seq:15}),false);
  assert.equal(g.inserted({...scope,receiptKey:'first',messageId:'insert-1',seq:15}),false);
  assert.equal(g.inserted({...scope,receiptKey:'first',messageId:'insert-2',seq:15}),true);
  assert.equal(g.offer(item('third')),'queued');
  g.observe(update(16,'idle','end_turn'));
  assert.equal(g.take(),undefined);
  g.observe(update(17,'running'));g.observe(update(18,'idle','end_turn'));
  assert.equal(g.take()?.kind,'next-prompt');
});

test('steer requests cancellation once, then waits for current confirmed cancellation',()=>{
  const g=gate();
  g.offer(item('already-queued'));
  g.offer(item('override','steer'));
  assert.equal(g.offer(item('override','steer')),'duplicate');
  assert.equal(g.offer(item('override','steer','different')),'conflict');
  assert.equal(g.take(),undefined);
  g.observe(update(11,'running'));
  assert.deepEqual(g.take(),{kind:'cancel',...scope});
  assert.equal(g.take(),undefined);
  assert.equal(g.observe({...update(13,'idle','cancelled'),epoch:11}),false);
  assert.equal(g.take(),undefined);
  g.observe(update(12,'requires_action'));
  assert.equal(g.take(),undefined);
  g.observe(update(14,'idle','cancelled'));
  assert.deepEqual(g.take(),{kind:'next-prompt',...scope,receiptKey:'override',items:[item('override','steer')]});
  assert.equal(g.status.pending,1);
  assert.equal(g.take(),undefined);
  assert.equal(g.offer(item('override','steer')),'duplicate');
});

test('ambiguous cancellation, mismatched receipts and disconnect never replay a branch',()=>{
  const g=gate();
  g.offer(item('steer','steer'));g.observe(update(11,'running'));assert.equal(g.take()?.kind,'cancel');
  g.observe(update(12,'idle','end_turn'));assert.equal(g.status.phase,'review');assert.equal(g.take(),undefined);
  const other=gate();other.offer(item('queue'));other.observe(update(11,'running'));other.observe(update(12,'idle','end_turn'));
  assert.equal(other.take()?.kind,'next-prompt');
  assert.equal(other.receiptLost({...scope,epoch:11}),false);
  assert.equal(other.receiptLost(scope),true);
  assert.equal(other.inserted({...scope,receiptKey:'queue',messageId:'late',seq:13}),false);
  assert.equal(other.observe(update(15,'idle','end_turn')),false);
  assert.equal(other.offer(item('different')),'review');
  assert.equal(other.take(),undefined);
});

test('fast ambiguous activity before insertion reply and unsolicited cancellation fail closed',()=>{
  const g=gate();g.offer(item('quick'));g.observe(update(11,'running'));g.observe(update(12,'idle','end_turn'));g.take();
  g.observe(update(13,'running'));
  assert.equal(g.status.phase,'review');
  assert.equal(g.inserted({...scope,receiptKey:'quick',messageId:'message-2',seq:14}),false);
  const cancelled=gate();cancelled.offer(item('wait'));cancelled.observe(update(11,'running'));
  cancelled.observe(update(12,'idle','cancelled'));
  assert.equal(cancelled.status.phase,'review');
  assert.equal(cancelled.take(),undefined);
});

test('duplicate requests are inert and a follow-up batch is bounded and ordered',()=>{
  const g=gate();
  const large='ñ'.repeat(1500);
  assert.equal(g.offer(item('too-big','queue',large+'x')),'invalid');
  for(let i=0;i<8;i++)assert.equal(g.offer(item('n'+i,'queue',large)),'queued');
  assert.equal(g.offer(item('overflow')),'full');
  assert.equal(g.offer(item('n0','queue',large)),'duplicate');
  g.observe(update(11,'running'));g.observe(update(12,'idle','end_turn'));
  const next=g.take();
  assert.equal(next?.kind,'next-prompt');
  assert.deepEqual(next?.kind==='next-prompt'&&next.items.map(x=>x.key),['n0','n1','n2']);
  assert.equal(g.status.pending,5);
});

test('a synthetic wire state_update only permits an intent after the same session is observed active',t=>{
  const g=gate(),input=new PassThrough(),output=new PassThrough();
  let seq=10,requests=0;
  const rpc=new JsonLineRpc(input,output,'jsonrpc',(method,value)=>{
    const wire=value as {sessionId:string;update:{sessionUpdate:string;state:Foreground;stopReason?:string}};
    if(method==='session/update'&&wire.update.sessionUpdate==='state_update')
      g.observe({...update(++seq,wire.update.state,wire.update.stopReason),sessionId:wire.sessionId});
  });
  t.after(()=>rpc.close());
  output.on('data',()=>requests++);
  function send(sessionId:string,state:Foreground,stopReason?:string){
    input.write(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'state_update',state,stopReason}}})+'\n');
  }
  g.offer(item('from-wire'));
  send(scope.sessionId,'idle','end_turn');send('wrong-session','running');
  assert.equal(g.take(),undefined);
  send(scope.sessionId,'running');send(scope.sessionId,'idle','end_turn');
  assert.equal(g.take()?.kind,'next-prompt');
  assert.equal(requests,0); // The gate emits local intents, never RPC requests or tasks.
});
