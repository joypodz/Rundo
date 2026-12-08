import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {Ledger} from '../packages/db/src/index.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';
import {makeProtocolFixture} from '../tests/helpers/server/legacy-preview/protocol-fixture.ts';
import {ProtocolFixtureSources} from '../packages/protocol/src/preview.ts';
import {scopedChannelProgress} from '../tests/helpers/server/legacy-preview/channel-progress.ts';

test('Mock channel progress is metadata only, resumable and pinned to the original source and actor',async t=>{
  const ledger=new Ledger(':memory:');t.after(()=>ledger.close());
  const who={tenant:'fixture',actor:'owner'},thread='CFIXTURE:1700000000.000001';
  const driver=new MockDriver(),plane=new ControlPlane(ledger,driver,'preview-mock');
  const scope={tenant:who.tenant,...ProtocolFixtureSources.slack};
  const {task}=plane.receiveExternal(scope,who,{...ProtocolFixtureSources.slack,thread,
    messageId:randomUUID(),text:'do not render fixture prompt'},()=>true)!;
  const running=await plane.tick(who,task.id);
  driver.finish(running!.externalId!);
  await plane.tick(who,task.id);
  const fixture=makeProtocolFixture(()=>undefined,'a'.repeat(64));
  const app=makeApp(plane,req=>{
    const actor=req.headers.get('authorization');return actor?{...who,actor}:undefined;
  },undefined,undefined,undefined,false,fixture);
  const stream=(provider='slack',target=thread,actor='owner',after='1',header='1')=>app.request(
    '/v1/mock/channels/'+provider+'/tasks/'+task.id+'/events?thread='+encodeURIComponent(target)+'&after='+after,
    {headers:{authorization:actor,'Last-Event-ID':header}});
  assert.equal((await stream('slack',thread,'')).status,401);
  assert.equal((await stream('slack',thread,'other')).status,404);
  assert.equal((await stream('slack','CFIXTURE:1700000000.000002')).status,404);
  assert.equal((await stream('feishu',thread)).status,404);
  assert.equal((await stream('slack',thread,'owner','1','2')).status,400);
  const feed=await stream();
  assert.equal(feed.status,200);
  assert.match(feed.headers.get('content-type')!,/text\/event-stream/);
  const text=await feed.text();
  assert.match(text,/id: 2[\s\S]*event: terminal/);
  assert.doesNotMatch(text,/id: 1\n|fixture prompt|模拟完成|externalId/);
});

test('Mock channel replay consumes separate bounded pages at 400ms without skipping events',async t=>{
  const ledger=new Ledger(':memory:');t.after(()=>ledger.close());
  const who={tenant:'fixture',actor:'owner'},thread='CFIXTURE:1700000000.000001';
  const scope={tenant:who.tenant,...ProtocolFixtureSources.slack};
  const {task}=ledger.receive(who,{...ProtocolFixtureSources.slack,thread,messageId:randomUUID(),text:'hidden fixture'},'preview-mock',undefined,true);
  let now=0;
  const reads:number[]=[];
  const store={get:()=>task,ownsTask:()=>true,taskState:()=>'succeeded',
    trace:(_owner:typeof who,_id:string,after:number)=>{
      reads.push(now);
      return after<2?[{seq:after+1,kind:'state',state:'succeeded'}]:[];
    }};
  const stream=await scopedChannelProgress(store,{now:()=>now,wait:async (ms,signal)=>{
    signal.throwIfAborted();now+=ms;
  }})(who,scope,thread,task.id,0,new AbortController().signal);
  assert.equal(stream.kind,'stream');
  if(stream.kind!=='stream')return;
  const body=await new Response(stream.body).text();
  assert.match(body,/id: 1[\s\S]*id: 2[\s\S]*event: terminal/);
  assert.deepEqual(reads,[0,400,800,800]);
});
