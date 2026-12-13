import assert from 'node:assert/strict';
import {test} from 'vitest';
import {Script} from 'node:vm';
import {planChatSend} from '../../apps/web/src/chat/send-plan.ts';
import {sendPlanJs} from '../../apps/web/src/chat/browser-sources.ts';
import {rundoLookup} from '../../apps/web/src/chat/guide.ts';

const ready={connected:true,sending:false,modelMode:false,hasModel:false,pending:false,checking:false,receiptFault:false};

test('one composer routes local queries, ordinary goals and opt-in model chat independently',()=>{
  const status=rundoLookup('/status')!;
  assert.deepEqual(planChatSend('/status',{...ready,lookup:status}),{kind:'local',lookup:'status'});
  assert.equal(planChatSend('请整理进度',ready).kind,'request');
  assert.equal(planChatSend('请整理进度',{...ready,hasModel:true}).kind,'request');
  assert.equal(planChatSend('/status',{...ready,lookup:status,modelMode:true}).kind,'blocked');
  assert.equal(planChatSend('/status',{...ready,lookup:status,modelMode:true,hasModel:true}).kind,'model');
  assert.equal(planChatSend('引用',{...ready,bareQuote:'引用'}).kind,'blocked');
  assert.equal(planChatSend('追加问题\n引用',{...ready,bareQuote:'引用'}).kind,'request');
});

test('ambiguous receipt never creates a fresh request, even if input looks like a local command',()=>{
  const state={...ready,pending:true,draft:'原始内容'};
  assert.equal(planChatSend('原始内容',state).kind,'retry');
  assert.equal(planChatSend('原始内容',{...state,checking:true}).kind,'blocked');
  assert.equal(planChatSend('原始内容',{...state,receiptFault:true}).kind,'blocked');
  assert.equal(planChatSend('/status',{...state,lookup:'status'}).kind,'blocked');
  assert.equal(planChatSend('新请求',{...ready,pending:true}).kind,'blocked');
  assert.deepEqual(planChatSend('/status',{...ready,pending:true,checking:true,lookup:'status'}),{kind:'local',lookup:'status'});
});

test('the browser and module agree across 2,048 combinations without an authorize or fallback path',()=>{
  const browser=new Script('('+sendPlanJs+')').runInNewContext() as typeof planChatSend;
  for(let mask=0;mask<2048;mask++){
    const on=(bit:number)=>Boolean(mask&(1<<bit));
    const text=on(0)?'问题':'';
    const flags={
      connected:on(1),sending:on(2),modelMode:on(3),hasModel:on(4),pending:on(5),checking:on(6),receiptFault:on(7),
      ...(on(8)?{draft:'问题'}:{}),...(on(9)?{bareQuote:'问题'}:{}),...(on(10)?{lookup:'guide' as const}:{})
    };
    const plan=planChatSend(text,flags);
    assert.equal(JSON.stringify(plan),JSON.stringify(browser(text,flags)));
    if(!text||!flags.connected||flags.sending||flags.bareQuote)assert.equal(plan.kind,'blocked');
    if(plan.kind==='request')assert.ok(!flags.draft&&!flags.lookup&&!flags.modelMode&&!flags.receiptFault&&!flags.pending&&!flags.checking);
    if(plan.kind==='retry')assert.ok(flags.draft===text&&!flags.modelMode&&!flags.receiptFault&&!flags.checking);
    if(plan.kind==='model')assert.ok(flags.hasModel&&flags.modelMode&&!flags.draft&&!flags.pending&&!flags.checking);
    if(plan.kind==='local')assert.ok(!flags.modelMode&&!flags.draft&&flags.lookup===plan.lookup);
    assert.ok(['blocked','request','retry','model','local'].includes(plan.kind));
  }
});
