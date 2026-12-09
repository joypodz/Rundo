import assert from 'node:assert/strict';
import test from 'node:test';
import {Ledger} from '../../helpers/server/data/index.ts';
import {MockDriver} from '../../helpers/agent-drivers/in-memory-driver.ts';
import {ControlPlane} from '../../helpers/server/legacy-preview/control-plane.ts';
import {makeApp} from '../../helpers/server/legacy-preview/app.ts';
import {makeTaskEvents} from '../../../apps/server/src/session/task-events.ts';

const who={tenant:'one',actor:'owner'};
const inbound={channel:'cli',installation:'test',thread:'thread',messageId:'unique',text:'private sample'};
test('state stream replays from the persisted cursor and never exposes task content',async t=>{
  const db=new Ledger(':memory:');t.after(()=>db.close());
  const driver=new MockDriver(),plane=new ControlPlane(db,driver,'mock');
  const task=plane.receive(who,inbound).task;
  await plane.tick(who,task.id);
  const app=makeApp(plane,req=>{
    const actor=req.headers.get('authorization');
    return actor?{...who,actor}:undefined;
  });
  const path='/v1/tasks/'+task.id+'/events';
  assert.equal((await app.request(path)).status,401);
  assert.equal((await app.request(path,{headers:{authorization:'other'}})).status,404);
  assert.equal((await app.request(path+'?after=1',{headers:{authorization:'owner','Last-Event-ID':'2'}})).status,400);
  const streamed=await app.request(path,{headers:{authorization:'owner','Last-Event-ID':'2'}});
  assert.match(streamed.headers.get('Content-Type')!,/^text\/event-stream/);
  const reader=streamed.body!.getReader();
  const first=new TextDecoder().decode((await reader.read()).value);
  assert.match(first,/id: 3\nevent: task/);
  assert.doesNotMatch(first,/id: 1|id: 2|private sample/);
  driver.finish(plane.get(who,task.id)!.externalId!);
  await plane.tick(who,task.id);
  const rest=await new Response(new ReadableStream({
    async pull(controller){const {done,value}=await reader.read();if(done)controller.close();else controller.enqueue(value);}
  })).text();
  assert.match(rest,/id: 4\nevent: task/);
  assert.match(rest,/event: terminal\ndata: {"state":"succeeded"}/);
  assert.doesNotMatch(rest,/private sample/);
});

test('state streams bound sessions and release slots on cancellation or timeout',async t=>{
  const db=new Ledger(':memory:');t.after(()=>db.close());
  const task=new ControlPlane(db,new MockDriver(),'mock').receive(who,inbound).task;
  const open=makeTaskEvents(db,200),cancel=new AbortController();
  const one=await open(who,task.id,1,cancel.signal),two=await open(who,task.id,1,cancel.signal);
  assert.equal((await open(who,task.id,1,cancel.signal)).kind,'busy');
  if(one.kind!=='stream'||two.kind!=='stream')throw Error('missing stream');
  await one.body.cancel();
  const third=await open(who,task.id,1,cancel.signal);
  assert.equal(third.kind,'stream');
  if(third.kind==='stream')await third.body.cancel();
  const response=new Response(two.body);
  assert.equal(await response.text(),'');
  const final=await open(who,task.id,1,cancel.signal);
  assert.equal(final.kind,'stream');
  cancel.abort();
});

test('an async terminal update occurring between reads does not drop its final trace event',async()=>{
  let first=true;
  const open=makeTaskEvents({
    ownsTask:async()=>true,
    taskState:async()=>'succeeded',
    trace:async(_who,_id,after)=>{
      if(first){first=false;return [];}
      return after<4?[{seq:4,kind:'state',state:'succeeded'}]:[];
    },
  });
  const result=await open(who,'test',3,new AbortController().signal);
  if(result.kind!=='stream')throw Error('stream missing');
  const text=await new Response(result.body).text();
  assert.match(text,/id: 4\nevent: task[\s\S]*event: terminal/);
});

test('batch cadence spaces durable replay pages rather than bursting through the buffer',async()=>{
  const {makeTaskEvents,parseEventCadence}=await import('../../../apps/server/src/session/task-events.ts');
  const moments:number[]=[];
  const owner={tenant:'test',actor:'one'};
  assert.equal(parseEventCadence(undefined),'normal');
  assert.equal(parseEventCadence('live'),'live');
  assert.equal(parseEventCadence('0'),undefined);
  const run=makeTaskEvents({
    ownsTask:()=>true,taskState:()=> 'running',
    trace:(_who,_id,after)=>{
      moments.push(performance.now());
      return Array.from({length:Math.max(0,31-after)},(_,i)=>({seq:after+i+1,kind:'state',state:'running'}));
    },
  },2000);
  const stream=await run(owner,'fixture',0,new AbortController().signal,'batch');
  assert.equal(stream.kind,'stream');
  if(stream.kind!=='stream')throw Error('missing stream');
  const reader=stream.body.getReader(),decoder=new TextDecoder();
  try{
    const one=await reader.read(),two=await reader.read();
    assert.match(decoder.decode(one.value),/id: 30\n/);
    assert.match(decoder.decode(two.value),/id: 31\n/);
    assert.ok(moments[1]-moments[0]>=350,'second page arrives at the next bounded cadence');
  }finally{await reader.cancel();}
});

test('stream slots also cap asynchronous owner checks before the database is queried',async()=>{
  const {makeTaskEvents}=await import('../../../apps/server/src/session/task-events.ts');
  let reads=0,release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const run=makeTaskEvents({
    ownsTask:async()=>{reads++;await gate;return false;},taskState:()=>undefined,trace:()=>[],
  });
  const who={tenant:'test',actor:'owner'},signal=new AbortController().signal;
  const first=run(who,'a',0,signal),second=run(who,'b',0,signal);
  try{
    assert.equal((await run(who,'c',0,signal)).kind,'busy');
    assert.equal(reads,2);
  }finally{release();}
  assert.equal((await first).kind,'missing');
  assert.equal((await second).kind,'missing');
  assert.equal((await run(who,'c',0,signal)).kind,'missing');
  assert.equal(reads,3);
});
