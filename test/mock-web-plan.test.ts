import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import {Ledger,MockDevices} from '../packages/db/src/index.ts';
import {MockDriver} from '../packages/agent-drivers/src/mock.ts';
import {ControlPlane} from '../apps/server/src/control-plane.ts';
import {makeApp} from '../apps/server/src/app.ts';

test('stale Web plan confirmation never dispatches, matching revision is admitted only once after restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-plan-')),dbPath=join(dir,'ledger.sqlite');
  let ledger=new Ledger(dbPath);t.after(async()=>{ledger.close();await rm(dir,{recursive:true,force:true});});
  const driver=new MockDriver();
  const make=()=>makeApp(new ControlPlane(ledger,driver,'preview-mock',()=>60_000),req=>{
    const actor=req.headers.get('authorization');
    return actor?{tenant:'fixture',actor}:undefined;
  });
  let app=make();
  const get=(path:string,actor='owner')=>app.request(path,{headers:{authorization:actor}});
  const post=(path:string,body:unknown,actor='owner')=>app.request(path,{method:'POST',
    headers:{authorization:actor,'content-type':'application/json'},body:JSON.stringify(body)});
  const path='/v1/mock/web-plans';
  const request={requestId:randomUUID(),prompt:'user-private mock prompt'};
  assert.equal((await post(path,request,'')).status,401);
  const a=await post(path,request);
  assert.equal(a.status,201);
  const {plan:one}=await a.json() as {plan:{id:string;revision:number;digest:string;steps:{id:string;enabled:boolean;node:string;label:string}[]}};
  assert.doesNotMatch(JSON.stringify(one),/user-private/);
  assert.equal((await post(path,request)).status,200);
  assert.equal((await get(path+'/'+one.id,'other')).status,404);
  const attention=async (actor='owner')=>(await (await get('/v1/web/inbox',actor)).json() as {pendingPlans:unknown[]}).pendingPlans;
  assert.deepEqual(await attention(),[{id:one.id,revision:1}]);
  assert.deepEqual(await attention('other'),[]);
  const second=await post(path+'/'+one.id+'/edit',{
    revision:one.revision,digest:one.digest,choices:one.steps.map(({label,...step},i)=>({...step,enabled:i===0,node:'cloud'})),
  });
  assert.equal(second.status,200);
  const {plan:two}=await second.json() as {plan:{revision:number;digest:string;tasks:string[]}};
  const stale={revision:one.revision,digest:one.digest,requestId:randomUUID()};
  assert.equal((await post(path+'/'+one.id+'/confirm',stale)).status,409);
  assert.equal(ledger.webTasks({tenant:'fixture',actor:'owner'},'').length,0);
  assert.equal(driver.starts,0);
  const confirmed={revision:two.revision,digest:two.digest,requestId:randomUUID()};
  const good=await post(path+'/'+one.id+'/confirm',confirmed);assert.equal(good.status,200);
  const first=await good.json() as {plan:{tasks:string[]};duplicate:boolean};
  assert.equal(first.plan.tasks.length,1);
  assert.equal(first.duplicate,false);
  assert.deepEqual(await attention(),[]);
  ledger.close();ledger=new Ledger(dbPath);app=make();
  const duplicate=await (await post(path+'/'+one.id+'/confirm',confirmed)).json() as {plan:{tasks:string[]};duplicate:boolean};
  assert.equal(duplicate.duplicate,true);assert.deepEqual(duplicate.plan.tasks,first.plan.tasks);
  assert.equal((await post(path+'/'+one.id+'/confirm',{...confirmed,requestId:randomUUID()})).status,409);
  const stored=ledger.get({tenant:'fixture',actor:'owner'},first.plan.tasks[0]);
  assert.equal(stored?.approval?.state,'pending');
  assert.match(stored?.text??'',/inspect \(cloud\)/);
  assert.equal(ledger.webTasks({tenant:'fixture',actor:'owner'},'').length,1);
  assert.equal(driver.starts,0);
});

test('direct Mock intake is durable, cannot be spoofed, and denies child tools',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-direct-')),dbPath=join(dir,'ledger.sqlite');
  let ledger=new Ledger(dbPath),driver=new MockDriver();
  const devices=new MockDevices(':memory:');
  t.after(async()=>{devices.close();ledger.close();await rm(dir,{recursive:true,force:true});});
  const owner={tenant:'fixture',actor:'owner'};
  let plane:ControlPlane;
  const make=()=>{
    plane=new ControlPlane(ledger,driver,'preview-mock',undefined,true);
    return makeApp(plane,req=>req.headers.get('authorization')==='owner'?owner:undefined,devices,undefined,undefined,true);
  };
  let app=make();
  const post=(path:string,body:unknown,session?:string)=>app.request(path,{method:'POST',
    headers:{authorization:'owner','content-type':'application/json',...(session?{'MCP-Session-Id':session}:{})},body:JSON.stringify(body)});
  const draft={requestId:randomUUID(),prompt:'direct synthetic'};
  const create=await post('/v1/mock/web-direct',draft);
  assert.equal(create.status,201);
  const {task}=await create.json() as {task:{id:string;mode:string}};
  assert.equal(task.mode,'direct');
  assert.equal((await post('/v1/tasks',{channel:'web',installation:'preview',thread:'web-console',
    messageId:'rundo:web-direct:'+draft.requestId,text:draft.prompt})).status,409);
  ledger.close();ledger=new Ledger(dbPath);driver=new MockDriver();app=make();
  const retry=await post('/v1/mock/web-direct',draft);assert.equal(retry.status,200);
  assert.equal((await retry.json() as {task:{id:string}}).task.id,task.id);
  assert.equal((await plane!.tick(owner,task.id))?.state,'running');
  assert.equal(ledger.get(owner,task.id)?.mode,'direct');
  const spawn={requestId:randomUUID(),prompt:'child synthetic'};
  assert.equal((await post('/v1/tasks/'+task.id+'/children',spawn)).status,409);
  assert.equal(ledger.taskTree(owner,task.id).length,1);
  const mcp='/v1/mock/tasks/'+task.id+'/mcp';
  const init=await post(mcp,{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',
    clientInfo:{name:'test',version:'1'},capabilities:{}}});
  const session=init.headers.get('MCP-Session-Id');assert.ok(session);
  await post(mcp,{jsonrpc:'2.0',method:'notifications/initialized'},session);
  const list=await (await post(mcp,{jsonrpc:'2.0',id:2,method:'tools/list'},session)).json() as {result:{tools:{name:string}[]}};
  assert.deepEqual(list.result.tools.map(t=>t.name),['session_read','session_trace']);
  for(const name of ['session_spawn','session_await','session_inputs','session_close','session_send']){
    const denied=await (await post(mcp,{jsonrpc:'2.0',id:3,method:'tools/call',params:{name,arguments:{...spawn,parentId:task.id}}},session)).json();
    assert.equal((denied as {error:{code:number}}).error.code,-32602);
  }
  assert.equal(ledger.taskTree(owner,task.id).length,1);
});
