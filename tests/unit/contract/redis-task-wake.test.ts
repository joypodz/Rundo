import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import test from 'node:test';
import {createRedisTaskWake,isTaskWakeMutation,taskWakeBus} from '../../../apps/server/src/bus/redis-task-wake.ts';
import {makeTaskEvents} from '../../../apps/server/src/session/task-events.ts';
import {makeApp} from '../../helpers/server/legacy-preview/app.ts';
import {ControlPlane} from '../../helpers/server/legacy-preview/control-plane.ts';
import {Ledger} from '../../helpers/server/data/index.ts';
import {MockDriver} from '../../helpers/agent-drivers/in-memory-driver.ts';

test('Redis task wakes are opt-in and do not outpace the stream limits',async t=>{
  assert.equal(createRedisTaskWake({}),undefined);
  const options={RUNDO_REDIS_EVENTS_NAMESPACE:'private-test'};
  for(const url of ['redis://example.com','rediss://example.com/?unsafe=1','http://127.0.0.1'])
    assert.throws(()=>createRedisTaskWake({...options,RUNDO_REDIS_EVENTS_URL:url}),/要求/);
  const configured=createRedisTaskWake({...options,RUNDO_REDIS_EVENTS_URL:'redis://127.0.0.1:6379'});
  configured?.close(); // No connection was started.
  assert.equal(isTaskWakeMutation('POST','/v1/tasks'),true);
  assert.equal(isTaskWakeMutation('POST','/v1/tasks/f9bc812a-06dc-42ff-9bec-40db1cbdd386/approval'),true);
  assert.equal(isTaskWakeMutation('GET','/v1/tasks'),false);
  assert.equal(isTaskWakeMutation('POST','/v1/mock/workbooks/e/notes'),false);
  let elapsed=0,publishes=0,onWake:(message:string)=>void=()=>assert.fail('no subscription');
  const bus=taskWakeBus({subscribe(listener){onWake=listener;},async publish(){publishes++;throw Error('offline');},close(){}},()=>elapsed);
  t.after(()=>bus.close());
  const abort=new AbortController();
  const pending=bus.wait(bus.stamp(),1_000,abort.signal);
  onWake('unexpected metadata');
  assert.equal(bus.stamp(),0);
  onWake('1');await pending;
  for(let i=0;i<100;i++)onWake('1');
  assert.equal(bus.stamp(),1);
  elapsed=50;bus.notify();bus.notify();
  await wait(0);
  assert.equal(bus.stamp(),2);
  assert.equal(publishes,1);
  const ending=bus.wait(bus.stamp(),1_000,abort.signal);
  abort.abort();await ending;
  const before=bus.stamp();
  bus.close();onWake('1');assert.equal(bus.stamp(),before);
});

test('Redis hints cause only scoped SQL reads and missed hints still resume the durable stream',async t=>{
  const who={tenant:'fixture',actor:'owner'},other={...who,actor:'other'};
  let reads=0,terminal=false,listener:(message:string)=>void=()=>{};
  const subscribed=Promise.withResolvers<void>();
  const wake=taskWakeBus({
    subscribe(receive){listener=receive;subscribed.resolve();},
    async publish(){throw Error('offline');},close(){},
  });
  t.after(()=>wake.close());
  const repository={
    ownsTask:(actor:typeof who)=>actor.actor===who.actor,
    taskState:()=>terminal?'succeeded':'running',
    trace:(actor:typeof who,_id:string,after:number)=>{
      assert.equal(actor.actor,who.actor);reads++;
      return terminal&&after===4?[{seq:5,kind:'state',state:'succeeded'}]:[];
    },
  };
  const open=makeTaskEvents(repository,1_500,undefined,wake);
  assert.equal((await open(other,'private-id',4,new AbortController().signal,'live')).kind,'missing');
  assert.equal(reads,0);
  const opened=await open(who,'private-id',4,new AbortController().signal,'live');
  if(opened.kind!=='stream')assert.fail();
  const response=new Response(opened.body).text();
  await subscribed.promise;
  for(let i=0;i<500;i++)listener('1');
  await wait(0);
  assert.ok(reads<=2);
  terminal=true; // Drop the only delivery for this commit; polling must still observe it.
  const outcome=await response;
  assert.match(outcome,/id: 5\nevent: task[\s\S]*event: terminal/);
  assert.doesNotMatch(outcome,/private-id|fixture|owner|id: 4/);
  assert.equal((outcome.match(/id: 5/g)??[]).length,1);
});

test('only authenticated successful task mutations publish local wake hints',async t=>{
  const ledger=new Ledger(':memory:');t.after(()=>ledger.close());
  const plane=new ControlPlane(ledger,new MockDriver(),'preview-mock');
  let published=0;
  const wake=taskWakeBus({subscribe(){},async publish(){published++;},close(){}});
  t.after(()=>wake.close());
  const who={tenant:'preview',actor:'owner'};
  const app=makeApp(plane,request=>request.headers.get('authorization')==='Fixture'?who:undefined,
    undefined,undefined,undefined,false,undefined,false,false,undefined,undefined,undefined,false,undefined,undefined,wake);
  const url='/v1/tasks',data={channel:'cli',installation:'fixture',thread:'thread',messageId:'one',text:'private'};
  const request=(authorized:boolean,body:unknown)=>app.request(url,{method:'POST',
    headers:{'content-type':'application/json',...(authorized?{authorization:'Fixture'}:{})},body:JSON.stringify(body)});
  assert.equal((await request(false,data)).status,401);
  assert.equal((await request(true,{})).status,400);
  assert.equal((await app.request(url,{headers:{authorization:'Fixture'}})).status,404);
  assert.equal(published,0);
  assert.equal((await request(true,data)).status,201);
  assert.equal(published,1);
});

test('Redis client sends only a fixed hint to a synthetic loopback broker',async t=>{
  const {createServer}=await import('node:net');
  const subscribed=Promise.withResolvers<void>();
  const sent=Promise.withResolvers<string[]>();
  const channel='rundo:task-wake:v1:fixture-notify',clients=new Set<import('node:net').Socket>();
  let listener:import('node:net').Socket|undefined;
  const bulk=(value:string)=>'$'+Buffer.byteLength(value)+'\r\n'+value+'\r\n';
  const server=createServer(socket=>{
    clients.add(socket);
    socket.on('close',()=>clients.delete(socket));
    let pending='';
    socket.setEncoding('utf8');
    socket.on('data',chunk=>{
      pending+=chunk;
      for(;;){
        const head=/^\*(\d+)\r\n/.exec(pending);
        if(!head)break;
        let offset=head[0].length;
        const words:string[]=[];
        for(let i=0;i<Number(head[1]);i++){
          const field=/^\$(\d+)\r\n/.exec(pending.slice(offset));
          if(!field)break;
          offset+=field[0].length;
          const size=Number(field[1]);
          if(offset+size+2>pending.length)break;
          words.push(pending.slice(offset,offset+size));offset+=size+2;
        }
        if(words.length!==Number(head[1]))break;
        pending=pending.slice(offset);
        if(words[0]?.toUpperCase()==='SUBSCRIBE'){
          listener=socket;
          socket.write('>3\r\n'+bulk('subscribe')+bulk(words[1]!)+':1\r\n',()=>subscribed.resolve());
        }else if(words[0]?.toUpperCase()==='PUBLISH'){
          socket.write(':1\r\n');
          listener?.write('>3\r\n'+bulk('message')+bulk(words[1]!)+bulk(words[2]!));
          sent.resolve(words);
        }else if(words[0]?.toUpperCase()==='HELLO')socket.write('%0\r\n');
        else socket.write('+OK\r\n');
      }
    });
  });
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  t.after(()=>{for(const client of clients)client.destroy();return new Promise<void>(resolve=>server.close(()=>resolve()));});
  const address=server.address();
  if(!address||typeof address==='string')assert.fail();
  const wake=createRedisTaskWake({RUNDO_REDIS_EVENTS_URL:'redis://127.0.0.1:'+address.port,RUNDO_REDIS_EVENTS_NAMESPACE:'fixture-notify'})!;
  t.after(()=>wake.close());
  const deadline=AbortSignal.timeout(2_000);
  const expect=async <T,>(promise:Promise<T>)=>Promise.race([promise,
    wait(2_000,undefined,{ref:false,signal:deadline}).then(()=>assert.fail('broker timeout'))]);
  const reading=wake.wait(wake.stamp(),2_000,deadline);
  await expect(subscribed.promise);
  listener?.write('>3\r\n'+bulk('message')+bulk(channel)+bulk('1'));
  await reading;
  assert.equal(wake.stamp(),1);
  wake.notify();
  assert.deepEqual(await expect(sent.promise),['PUBLISH',channel,'1']);
});
