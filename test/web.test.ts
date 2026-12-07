import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { Store } from '../src/storage/sqlite-store.ts';
import { webServer } from '../src/web.ts';
import { runOne } from '../src/core/worker.ts';
import type { Executor } from '../src/core/contracts.ts';
import type { AddressInfo } from 'node:net';

test('HTTP 浏览器入口：并行接单、去重、会话隔离、取消和交付',async t=>{
  const db=new Store(':memory:');
  const server=webServer(db);
  server.listen(0,'127.0.0.1');
  t.after(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));db.close();});
  await once(server,'listening');
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  async function start(){
    const response=await fetch(url);
    assert.match(await response.text(),/云端验收台/);
    return response.headers.get('set-cookie')!.split(';')[0];
  }
  const cookie=await start(), other=await start();
  const post=(path:string,body:unknown,identity=cookie,header=true)=>fetch(url+path,{
    method:'POST',headers:{cookie:identity,'content-type':'application/json',...(header?{'x-rundo-request':'1'}:{})},body:JSON.stringify(body)
  });
  assert.equal((await post('/api/tasks',{text:'A',eventId:randomUUID()},cookie,false)).status,403);
  const payload={text:'A',eventId:randomUUID()};
  const res=await post('/api/tasks',payload);assert.equal(res.status,201);const {task:a}=await res.json();
  assert.equal(a.state,'queued');
  const repeat=await post('/api/tasks',payload);assert.equal((await repeat.json()).task.id,a.id);
  let release!:()=>void;
  const barrier=new Promise<void>(r=>release=r);
  const worker:Executor={capabilities:{cancellation:true,interactiveApproval:false,resume:false},async run(){
    await barrier;return {summary:'已交付',verification:'演示'};
  }};
  const active=runOne(db,new Map([['demo',worker]]));
  const get=(identity=cookie)=>fetch(url+'/api/tasks',{headers:{cookie:identity}}).then(r=>r.json());
  try{
    const {task:b}=await (await post('/api/tasks',{text:'B',eventId:randomUUID()})).json();
    assert.equal(b.state,'queued');
    assert.equal((await get()).tasks.find((x:{id:string})=>x.id===a.id).state,'running');
    assert.deepEqual((await get(other)).tasks,[]);
    const denial=await post('/api/tasks/'+b.id+'/cancel',{},other);
    assert.equal(denial.status,404,await denial.text());
    const cancelled=await (await post('/api/tasks/'+b.id+'/cancel',{})).json();assert.equal(cancelled.task.state,'cancelled');
  }finally{release();await active;}
  const result=(await get()).tasks.find((x:{id:string})=>x.id===a.id);
  assert.equal(result.state,'succeeded');assert.equal(result.result.summary,'已交付');
});

test('队列满时，完全重发仍返回原任务，不再占用名额', async t=>{
  const {post,list}=await saturationCase(t);
  const a={text:'首条任务',eventId:randomUUID()};
  const first=await post(a);assert.equal(first.status,201);
  const {task}=await first.json();
  await Promise.all(Array.from({length:9},async(_,i)=>{
    assert.equal((await post({text:'补足队列 '+i,eventId:randomUUID()})).status,201);
  }));
  assert.equal((await post({text:'第十一条',eventId:randomUUID()})).status,429);
  const duplicate=await post(a);
  assert.equal(duplicate.status,200);
  assert.equal((await duplicate.json()).task.id,task.id);
  assert.equal(await list(),10);
});

test('同一消息 ID 带不同任务内容时拒绝，并保留原任务', async t=>{
  const {post,list}=await saturationCase(t);
  const eventId=randomUUID();
  const original=await post({eventId,text:'原始任务'});assert.equal(original.status,201);
  const conflict=await post({eventId,text:'另一项任务'});
  assert.equal(conflict.status,409);
  assert.equal(await list(),1);
});

async function saturationCase(t:import('node:test').TestContext){
  const db=new Store(':memory:'),server=webServer(db);
  server.listen(0,'127.0.0.1');
  t.after(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));db.close();});
  await once(server,'listening');
  const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  const response=await fetch(origin);await response.text();
  const cookie=response.headers.get('set-cookie')!.split(';')[0];
  return {
    post:(body:unknown)=>fetch(origin+'/api/tasks',{method:'POST',headers:{cookie,'content-type':'application/json','x-rundo-request':'1'},body:JSON.stringify(body)}),
    list:async()=>((await (await fetch(origin+'/api/tasks',{headers:{cookie}})).json()).tasks as unknown[]).length
  };
}

test('场景是接单协议的一部分，不能选择真实执行器或误合并不同场景',async t=>{
  const {post,list}=await saturationCase(t);
  const forbidden=await post({eventId:randomUUID(),text:'不能调用真实 Agent',scenario:'codex-app-server'});
  assert.equal(forbidden.status,400);
  const request={eventId:randomUUID(),text:'发生超时',scenario:'timeout'};
  const response=await post(request);assert.equal(response.status,201);
  assert.equal((await response.json()).task.scenario,'timeout');
  const conflict=await post({...request,scenario:'success'});
  assert.equal(conflict.status,409);
  assert.equal(await list(),1);
});

test('网页失败和超时都回原会话的真实通知队列，各仅一条',async t=>{
  const db=new Store(':memory:'),server=webServer(db);
  server.listen(0,'127.0.0.1');
  t.after(async()=>{await new Promise<void>(r=>server.close(()=>r()));db.close();});
  await once(server,'listening');
  const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  async function session(){const x=await fetch(origin);await x.text();return x.headers.get('set-cookie')!.split(';')[0];}
  const cookie=await session(), outsider=await session();
  const get=(path:string,identity=cookie)=>fetch(origin+path,{headers:{cookie:identity}}).then(r=>r.json());
  const {mockExecutor}=await import('../src/agents/mock.ts');
  const registry=new Map([['demo-failure',mockExecutor('failure',20)],['demo-timeout',mockExecutor('timeout',20)]]);
  const ids:string[]=[];
  for(const scenario of ['failure','timeout']){
    const {task}=await (await fetch(origin+'/api/tasks',{method:'POST',headers:{cookie,'content-type':'application/json','x-rundo-request':'1'},body:JSON.stringify({scenario,text:'网页回执 '+scenario,eventId:randomUUID()})})).json();
    assert.equal(task.state,'queued');ids.push(task.id);
    await runOne(db,registry,2500);
    const saved=(await get('/api/tasks')).tasks.find((x:{id:string})=>x.id===task.id);
    assert.equal(saved.state,'failed');assert.equal(saved.result,null);
    assert.match(saved.error,scenario==='timeout'?/超时/:/模拟执行器报告失败/);
  }
  const inbox=(await get('/api/inbox')).messages;
  assert.deepEqual(inbox.map((x:{id:string})=>x.id),ids.map(id=>id+':terminal'));
  assert.deepEqual((await get('/api/inbox',outsider)).messages,[]);
  assert.equal(await runOne(db,registry),false);
  assert.equal((await get('/api/inbox')).messages.length,2);
});

test('网页显式重试只生成一个子任务，保留原失败，待核对不可重试',async t=>{
  const db=new Store(':memory:'),server=webServer(db);
  server.listen(0,'127.0.0.1');
  t.after(async()=>{await new Promise<void>(r=>server.close(()=>r()));db.close();});
  await once(server,'listening');
  const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  async function session(){const x=await fetch(origin);await x.text();return x.headers.get('set-cookie')!.split(';')[0];}
  const cookie=await session(), other=await session();
  const post=(path:string,body:unknown,identity=cookie)=>fetch(origin+path,{method:'POST',headers:{cookie:identity,'content-type':'application/json','x-rundo-request':'1'},body:JSON.stringify(body)});
  const make=async(text:string)=>(await (await post('/api/tasks',{text,scenario:'failure',eventId:randomUUID()})).json()).task;
  const first=await make('测试失败重试');
  const pending=db.claim(30000)!;
  assert.equal(pending.id,first.id);
  db.finish(first.id,pending.token!,'failed',null,'模拟失败');
  const path='/api/tasks/'+first.id+'/retry';
  assert.equal((await post(path,{eventId:randomUUID()},other)).status,404);
  const eventId=randomUUID();
  const created=await post(path,{eventId});assert.equal(created.status,201);
  const {task:child}=await created.json();
  assert.equal(child.retryOf,first.id);assert.equal(child.scenario,'success');assert.equal(child.state,'queued');
  assert.notEqual(child.id,first.id);assert.equal(db.get(first.id)?.state,'failed');
  const repeat=await post(path,{eventId:randomUUID()});assert.equal(repeat.status,200);
  assert.equal((await repeat.json()).task.id,child.id);
  const {demoExecutor}=await import('../src/agents/mock.ts');
  await runOne(db,new Map([['demo',demoExecutor]]),5000);
  assert.equal(db.get(child.id)?.state,'succeeded');
  const uncertain=await make('状态未知');
  assert.equal(db.claim(10,0)?.id,uncertain.id);db.recover(11);
  assert.equal((await post('/api/tasks/'+uncertain.id+'/retry',{eventId:randomUUID()})).status,409);
  assert.equal((await (await fetch(origin+'/api/tasks',{headers:{cookie}})).json()).tasks.length,3);
});

test('审批场景在同一浏览器会话明确批准后才进入队列',async t=>{
  const db=new Store(':memory:'),server=webServer(db);
  server.listen(0,'127.0.0.1');
  t.after(async()=>{await new Promise<void>(r=>server.close(()=>r()));db.close();});
  await once(server,'listening');
  const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  async function session(){const x=await fetch(origin);await x.text();return x.headers.get('set-cookie')!.split(';')[0];}
  const cookie=await session(), other=await session();
  const post=(path:string,body:unknown,identity=cookie)=>fetch(origin+path,{method:'POST',headers:{cookie:identity,'content-type':'application/json','x-rundo-request':'1'},body:JSON.stringify(body)});
  const create=await post('/api/tasks',{text:'执行演示',scenario:'approval',eventId:randomUUID()});
  assert.equal(create.status,201);
  const {task}=await create.json();
  assert.equal(task.state,'waiting_approval');
  assert.equal(db.claim(1000),undefined);
  const decision='/api/tasks/'+task.id+'/approval';
  assert.equal((await post(decision,{decision:'approve'},other)).status,404);
  assert.equal((await post(decision,{decision:'approve'})).status,200);
  assert.equal(db.get(task.id)?.state,'queued');
  assert.equal((await post(decision,{decision:'approve'})).status,200);
  assert.equal((await post(decision,{decision:'reject'})).status,409);
  assert.equal(db.claim(1000)?.id,task.id);
  const reject=await (await post('/api/tasks',{text:'拒绝演示',scenario:'approval',eventId:randomUUID()})).json();
  const denied=await post('/api/tasks/'+reject.task.id+'/approval',{decision:'reject'});
  assert.equal(denied.status,200);assert.equal(db.get(reject.task.id)?.state,'cancelled');
  assert.equal(db.claim(1000),undefined);
  const inbox=db.db.prepare('SELECT id FROM outbox WHERE id LIKE ? ORDER BY id').all(reject.task.id+':%');
  assert.deepEqual(inbox.map(x=>x.id),[reject.task.id+':approval',reject.task.id+':terminal']);
});

test('任务状态轨迹有序、无重复，且不向其他会话暴露',async t=>{
  const db=new Store(':memory:'),server=webServer(db);
  server.listen(0,'127.0.0.1');
  t.after(async()=>{await new Promise<void>(r=>server.close(()=>r()));db.close();});
  await once(server,'listening');
  const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  async function session(){const x=await fetch(origin);await x.text();return x.headers.get('set-cookie')!.split(';')[0];}
  const cookie=await session(), other=await session();
  const post=(path:string,body:unknown)=>fetch(origin+path,{method:'POST',headers:{cookie,'content-type':'application/json','x-rundo-request':'1'},body:JSON.stringify(body)});
  const input={text:'验证轨迹',scenario:'approval',eventId:randomUUID()};
  const {task}=await (await post('/api/tasks',input)).json();
  await post('/api/tasks',input);
  await post('/api/tasks/'+task.id+'/approval',{decision:'approve'});
  await post('/api/tasks/'+task.id+'/approval',{decision:'approve'});
  const claim=db.claim(10000)!;
  db.finish(claim.id,claim.token!,'succeeded',{summary:'完成',verification:'替身'},null);
  const path=origin+'/api/tasks/'+task.id+'/timeline';
  assert.equal((await fetch(path,{headers:{cookie:other}})).status,404);
  const response=await fetch(path,{headers:{cookie}});
  assert.equal(response.status,200);
  const {events}=await response.json();
  assert.deepEqual(events.map((e:{state:string})=>e.state),['waiting_approval','queued','running','succeeded']);
});

test('过期审批拒绝迟到批准，不占队列，且只投递一次终态通知',async t=>{
  const db=new Store(':memory:'),server=webServer(db);
  server.listen(0,'127.0.0.1');
  t.after(async()=>{await new Promise<void>(r=>server.close(()=>r()));db.close();});
  await once(server,'listening');
  const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  const home=await fetch(origin);await home.text();
  const cookie=home.headers.get('set-cookie')!.split(';')[0];
  const post=(path:string,body:unknown)=>fetch(origin+path,{method:'POST',headers:{cookie,'content-type':'application/json','x-rundo-request':'1'},body:JSON.stringify(body)});
  const make=async()=> (await (await post('/api/tasks',{text:'审批到期',scenario:'approval',eventId:randomUUID()})).json()).task;
  const late=await make(), idle=await make();
  assert.ok(late.approvalDeadline> Date.now());
  db.db.prepare('UPDATE tasks SET created_at=? WHERE id IN (?,?)').run(Date.now()-1000*3600,late.id,idle.id);
  assert.equal((await post('/api/tasks/'+late.id+'/approval',{decision:'approve'})).status,409);
  assert.equal(db.get(late.id)?.state,'cancelled');
  db.recover();db.recover();
  assert.equal(db.get(idle.id)?.state,'cancelled');
  assert.equal(db.claim(1000),undefined);
  const inbox=(await (await fetch(origin+'/api/inbox',{headers:{cookie}})).json()).messages;
  for(const task of [late,idle]){
    const final=inbox.filter((m:{id:string})=>m.id===task.id+':terminal');
    assert.equal(final.length,1);assert.match(final[0].text,/审批已过期/);
    const trace=(await (await fetch(origin+'/api/tasks/'+task.id+'/timeline',{headers:{cookie}})).json()).events;
    assert.equal(trace.filter((e:{state:string})=>e.state==='cancelled').length,1);
  }
  for(let i=0;i<10;i++)assert.equal((await post('/api/tasks',{text:'新任务 '+i,eventId:randomUUID()})).status,201);
});

test('明确跟进只归原任务，重发不重复，完成与重启不会吞掉未处理的跟进',async t=>{
  const {mkdtemp,rm}=await import('node:fs/promises');
  const {join}=await import('node:path');
  const {tmpdir}=await import('node:os');
  const folder=await mkdtemp(join(tmpdir(),'rundo-followup-'));
  const file=join(folder,'rundo.sqlite');
  let db=new Store(file), server=webServer(db);
  async function start(){server.listen(0,'127.0.0.1');await once(server,'listening');return 'http://127.0.0.1:'+(server.address() as AddressInfo).port;}
  function close(){return new Promise<void>(r=>server.close(()=>r()));}
  t.after(async()=>{if(server.listening)await close();db.close();await rm(folder,{recursive:true,force:true});});
  let origin=await start();
  async function session(){const x=await fetch(origin);await x.text();return x.headers.get('set-cookie')!.split(';')[0];}
  const cookie=await session(), outsider=await session();
  const post=(path:string,body:unknown,identity=cookie)=>fetch(origin+path,{method:'POST',headers:{cookie:identity,'content-type':'application/json','x-rundo-request':'1'},body:JSON.stringify(body)});
  const create=async(text:string)=>(await (await post('/api/tasks',{text,eventId:randomUUID()})).json()).task.id;
  const a=await create('A');
  const live=db.claim(30000)!;
  assert.equal(live.id,a);
  const b=await create('B');
  const path=(id:string)=>'/api/tasks/'+id+'/followups';
  const get=(id:string,identity=cookie)=>fetch(origin+path(id),{headers:{cookie:identity}});
  const message={text:'只补充给 A',eventId:randomUUID()};
  assert.equal((await post(path(a),message,outsider)).status,404);
  assert.equal((await post(path(a),message)).status,201);
  assert.equal((await post(path(a),message)).status,200);
  assert.equal((await post(path(b),message)).status,409);
  assert.equal((await get(a,outsider)).status,404);
  assert.equal((await (await get(a)).json()).followups[0].status,'pending');
  db.finish(a,live.token!,'succeeded',{summary:'A 已完成',verification:'模拟'},null);
  await close();db.close();
  db=new Store(file);server=webServer(db);origin=await start();
  const {followups}=await (await get(a)).json();
  assert.deepEqual(followups.map((m:{text:string,status:string})=>[m.text,m.status]),[['只补充给 A','unconfirmed']]);
  assert.deepEqual((await (await get(b)).json()).followups,[]);
  assert.equal((await post(path(a),message)).status,200);
  assert.equal((await post(path(a),{...message,eventId:randomUUID()})).status,409);
  assert.equal((await post('/api/tasks/'+b+'/cancel',{})).status,200);
  assert.equal((await post(path(b),{text:'不要重启 B',eventId:randomUUID()})).status,409);
  assert.equal(db.get(b)?.state,'cancelled');assert.equal(db.claim(1000),undefined);
});

test('仅确认成功的 Mock 实际读取过的跟进；读取后的迟到消息保留但不冒充已处理',async t=>{
  const db=new Store(':memory:'),server=webServer(db);
  server.listen(0,'127.0.0.1');
  t.after(async()=>{await new Promise<void>(r=>server.close(()=>r()));db.close();});
  await once(server,'listening');
  const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  const home=await fetch(origin);await home.text();const cookie=home.headers.get('set-cookie')!.split(';')[0];
  const post=(path:string,body:unknown)=>fetch(origin+path,{method:'POST',headers:{cookie,'content-type':'application/json','x-rundo-request':'1'},body:JSON.stringify(body)});
  const {task}=await (await post('/api/tasks',{text:'原任务',eventId:randomUUID()})).json();
  const path='/api/tasks/'+task.id+'/followups';
  assert.equal((await post(path,{text:'执行器读到的',eventId:randomUUID()})).status,201);
  const executor:Executor={capabilities:{cancellation:true,interactiveApproval:false,resume:false,followups:true},async run(_,{readFollowups}){
    assert.deepEqual(readFollowups!().map(m=>m.text),['执行器读到的']);
    assert.equal((await post(path,{text:'执行器读取后才到的',eventId:randomUUID()})).status,201);
    return {summary:'已完成',verification:'模拟'};
  }};
  await runOne(db,new Map([['demo',executor]]));
  const {followups}=await (await fetch(origin+path,{headers:{cookie}})).json();
  assert.deepEqual(followups.map((m:{status:string})=>m.status),['processed','unconfirmed']);
});
