import type {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {previewControlPlane} from '../tests/helpers/server/preview-control-plane.ts';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import {WebChannelSource} from '../packages/protocol/src/preview.ts';
import {Ledger,MockDevices} from '../packages/db/src/index.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';

test('stale Web plan confirmation never dispatches, matching revision is admitted only once after restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-plan-')),dbPath=join(dir,'ledger.sqlite');
  let now=Date.now(),ledger=new Ledger(dbPath,()=>now);t.after(async()=>{ledger.close();await rm(dir,{recursive:true,force:true});});
  const driver=new MockDriver();
  let plane:ControlPlane;
  const make=()=>makeApp(plane=previewControlPlane(ledger,driver,'preview-mock',()=>60_000,true),req=>{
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
  const first=await good.json() as {plan:{rootTaskId:string;tasks:string[]};duplicate:boolean};
  assert.equal(first.plan.tasks.length,0);
  assert.equal(first.duplicate,false);
  assert.deepEqual(await attention(),[]);
  ledger.close();ledger=new Ledger(dbPath,()=>now);app=make();
  const duplicate=await (await post(path+'/'+one.id+'/confirm',confirmed)).json() as {plan:{rootTaskId:string;tasks:string[]};duplicate:boolean};
  assert.equal(duplicate.duplicate,true);assert.deepEqual(duplicate.plan,first.plan);
  assert.equal((await post(path+'/'+one.id+'/confirm',{...confirmed,requestId:randomUUID()})).status,409);
  const owner={tenant:'fixture',actor:'owner'},root=first.plan.rootTaskId;
  const stored=ledger.get(owner,root);
  assert.equal(stored?.approval?.state,'pending');
  assert.equal(ledger.children(owner,root)?.length,0);
  assert.equal(driver.starts,0);
  assert.equal((await post('/v1/tasks/'+root+'/approval',{approvalId:stored!.approval!.id,
    actionDigest:stored!.approval!.actionDigest,decision:'approve'})).status,200);
  driver.loseStartReply=true;
  assert.equal((await plane!.tick(owner,root))?.state,'submitting');
  assert.equal(ledger.children(owner,root)?.length,0);
  ledger.close();ledger=new Ledger(dbPath,()=>now);app=make();
  now+=2000;
  assert.equal((await plane!.tick(owner,root))?.state,'running');
  assert.equal(driver.starts,1);
  assert.equal(ledger.webTasks(owner,'').length,1);
  const view=(await (await get(path+'/'+one.id)).json() as {plan:{tasks:string[]}}).plan;
  assert.equal(view.tasks.length,1);
  const child=view.tasks[0];
  assert.equal(ledger.get(owner,child)?.approval?.state,'pending');
  assert.match(ledger.get(owner,child)?.text??'',/inspect \(cloud\)/);
  assert.equal(ledger.taskTree(owner,root).length,2);
  ledger.close();ledger=new Ledger(dbPath,()=>now);app=make();
  await plane!.tick(owner,root);
  const final=(await (await post(path+'/'+one.id+'/confirm',confirmed)).json() as {plan:{tasks:string[]}});
  assert.deepEqual(final.plan.tasks,[child]);
  assert.equal(ledger.taskTree(owner,root).length,2);
  await plane!.cancel(owner,root);
  assert.equal(ledger.get(owner,child)?.state,'cancelled');
  assert.equal(driver.starts,1);
});

test('direct Mock intake is durable, cannot be spoofed, and denies child tools',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-direct-')),dbPath=join(dir,'ledger.sqlite');
  let ledger=new Ledger(dbPath),driver=new MockDriver();
  const devices=new MockDevices(':memory:');
  t.after(async()=>{devices.close();ledger.close();await rm(dir,{recursive:true,force:true});});
  const owner={tenant:'fixture',actor:'owner'};
  let plane:ControlPlane;
  const make=()=>{
    plane=previewControlPlane(ledger,driver,'preview-mock',undefined,true);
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

test('project admission binds its scope to the request and groups private metadata after restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-project-')),dbPath=join(dir,'ledger.sqlite');
  let ledger=new Ledger(dbPath);
  t.after(async()=>{ledger.close();await rm(dir,{recursive:true,force:true});});
  const appFor=()=>makeApp(previewControlPlane(ledger,new MockDriver(),'preview-mock',()=>60_000,true),req=>{
    const actor=req.headers.get('authorization');
    return actor?{tenant:'fixture',actor}:undefined;
  });
  let app=appFor();
  const url='/v1/mock/web-project-tasks';
  const send=(body:unknown,actor='owner')=>app.request(url,{method:'POST',
    headers:{authorization:actor,'content-type':'application/json'},body:JSON.stringify(body)});
  const read=(query:string,actor='owner')=>app.request(url+'?'+query,{headers:{authorization:actor}});
  const draft={requestId:randomUUID(),prompt:'private project content',projectId:'one'};
  assert.equal((await send({...draft,projectId:'hidden/path'})).status,400);
  assert.equal((await read('projectId=one','')).status,401);
  const first=await send(draft);assert.equal(first.status,201);
  const {task}=await first.json() as {task:{id:string;projectId:string}};
  assert.equal(task.projectId,'one');
  assert.equal((await send({...draft,projectId:'two'})).status,409);
  assert.equal((await send({...draft,requestId:randomUUID(),projectId:'two'})).status,201);
  assert.equal((await send({...draft,requestId:randomUUID()},'other')).status,201);
  ledger.close();ledger=new Ledger(dbPath);app=appFor();
  const again=await send(draft);assert.equal(again.status,200);
  assert.equal((await again.json() as {task:{id:string}}).task.id,task.id);
  const owned=await read('projectId=one');assert.equal(owned.status,200);
  const raw=await owned.text();
  assert.doesNotMatch(raw,/private project content|actor|digest/);
  assert.deepEqual(JSON.parse(raw),{projectId:'one',tasks:[{id:task.id,state:'queued',approval:'pending'}],nextAfter:null});
  assert.deepEqual((await (await read('projectId=one&after='+task.id)).json() as {tasks:unknown[]}).tasks,[]);
  const other=await (await read('projectId=one','other')).text();
  assert.ok(!other.includes(task.id));
  const owner={tenant:'fixture',actor:'owner'};
  const privateArtifact=ledger.writeMockArtifact(owner,task.id,{requestId:randomUUID(),name:'capsule.txt',text:'private source bytes'});
  assert.ok(privateArtifact);
  const picks=await app.request('/v1/mock/web-project-artifacts?projectId=one',{headers:{authorization:'owner'}});
  const picksText=await picks.text();
  assert.match(picksText,/capsule.txt/);
  assert.doesNotMatch(picksText,/private source bytes/);
  const choice={...draft,requestId:randomUUID(),prompt:'synthetic task referencing only metadata',artifactRefs:[privateArtifact.ref]};
  assert.equal((await send({...choice,projectId:'two'})).status,409);
  assert.equal((await send(choice,'other')).status,409);
  const next=await send(choice);
  assert.equal(next.status,201);
  const admitted=(await next.json() as {task:{id:string;text:string}}).task;
  assert.equal(admitted.text,choice.prompt);
  assert.doesNotMatch(admitted.text,/private source bytes|artifact:\/\//);
  assert.equal((await send({...choice,artifactRefs:[]})).status,409);
  ledger.close();ledger=new Ledger(dbPath);app=appFor();
  assert.equal((await send(choice)).status,200);
  const context=await app.request(url+'/'+admitted.id+'/context',{headers:{authorization:'owner'}});
  assert.deepEqual(await context.json(),{artifacts:[{name:'capsule.txt',ref:privateArtifact.ref,bytes:20}]});
  assert.equal((await app.request(url+'/'+admitted.id+'/context',{headers:{authorization:'other'}})).status,404);
});

test('Web strict settings apply only to new Mock admissions and cannot relax server policy',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-web-strict-')),file=join(dir,'ledger.sqlite');
  let ledger=new Ledger(file);
  t.after(async()=>{ledger.close();await rm(dir,{recursive:true,force:true});});
  const driver=new MockDriver(),owner={tenant:'fixture',actor:'owner'};
  const make=(required=false)=>makeApp(previewControlPlane(ledger,driver,'preview-mock',required?()=>60_000:undefined,true),r=>{
    const actor=r.headers.get('authorization');return actor?{tenant:owner.tenant,actor}:undefined;
  });
  let app=make();
  const route='/v1/mock/web-approval-setting';
  const request=(path:string,body?:unknown,actor='owner')=>app.request(path,{
    method:body===undefined?'GET':'POST',headers:{authorization:actor,'content-type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  const submit=async(actor='owner')=>{
    const result=await request('/v1/mock/web-direct',{requestId:randomUUID(),prompt:'synthetic'},actor);
    assert.equal(result.status,201);
    return (await result.json() as {task:{id:string;approval?:{state:string}}}).task;
  };
  assert.equal((await request(route,undefined,'')).status,401);
  const before=await submit();assert.equal(before.approval,undefined);
  assert.equal((await request(route,{mode:'strict',revision:0})).status,200);
  assert.equal((await request(route,{mode:'inherit',revision:0})).status,409);
  assert.equal(ledger.get(owner,before.id)?.approval,undefined);
  ledger.close();ledger=new Ledger(file);app=make();
  const strict=await submit();assert.equal(strict.approval?.state,'pending');
  assert.equal((await submit('other')).approval,undefined);
  assert.equal((await request(route,{mode:'inherit',revision:1})).status,200);
  assert.equal((await submit()).approval,undefined);
  assert.equal(ledger.get(owner,strict.id)?.approval?.state,'pending');
  app=make(true);
  assert.equal((await submit()).approval?.state,'pending');
});

test('Web composer defaults are principal-scoped, revision-fenced and never alter existing tasks',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-web-composer-default-')),file=join(dir,'ledger.sqlite');
  let ledger=new Ledger(file);
  t.after(async()=>{ledger.close();await rm(dir,{recursive:true,force:true});});
  const driver=new MockDriver(),owner={tenant:'fixture',actor:'owner'};
  const make=(allow=true)=>makeApp(previewControlPlane(ledger,driver,'preview-mock',undefined,allow),r=>{
    const actor=r.headers.get('authorization');return actor?{tenant:owner.tenant,actor}:undefined;
  });
  let app=make();
  const path='/v1/mock/web-composer-default';
  const request=(body?:unknown,actor='owner')=>app.request(path,{
    method:body===undefined?'GET':'POST',headers:{authorization:actor,'content-type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  const initial={setting:{mode:'manual',revision:0},planAvailable:true,effectiveMode:'manual',mockOnly:true};
  assert.equal((await request(undefined,'')).status,401);
  assert.deepEqual(await (await request()).json(),initial);
  const directResponse=await app.request('/v1/mock/web-direct',{method:'POST',
    headers:{authorization:'owner','content-type':'application/json'},
    body:JSON.stringify({requestId:randomUUID(),prompt:'synthetic direct task'}),
  });
  const {task}=await directResponse.json() as {task:{id:string}};
  assert.ok(task.id);
  assert.equal((await request({mode:'plan',revision:0})).status,200);
  assert.equal((await request({mode:'direct',revision:0})).status,409);
  assert.deepEqual(await (await request(undefined,'another')).json(),initial);
  assert.equal(ledger.get(owner,task.id)?.mode,'direct');
  assert.equal(ledger.pendingWebPlans(owner).length,0);
  assert.equal(driver.starts,0);
  ledger.close();ledger=new Ledger(file);app=make(false);
  const settings=await (await request()).json();
  assert.deepEqual(settings,{setting:{mode:'plan',revision:1},planAvailable:false,effectiveMode:'manual',mockOnly:true});
  assert.equal((await request({mode:'plan',revision:1})).status,409);
  assert.equal((await request({mode:'direct',revision:1})).status,200);
  assert.equal(ledger.webComposerDefault(owner).mode,'direct');
});

test('Web Mock child depth never exceeds the snapshot bound to its root at admission',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-web-depth-')),file=join(dir,'ledger.sqlite');
  let db=new Ledger(file);
  t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
  const owner={tenant:'fixture',actor:'owner'},other={...owner,actor:'another'},driver=new MockDriver();
  let plane:ControlPlane;
  const make=(enabled=true)=>makeApp(plane=previewControlPlane(db,driver,'preview-mock',undefined,enabled),r=>{
    const actor=r.headers.get('authorization');return actor?{tenant:owner.tenant,actor}:undefined;
  });
  let app=make();
  const path='/v1/mock/web-depth-setting';
  const call=(p:string,body?:unknown,actor='owner')=>app.request(p,{
    method:body===undefined?'GET':'POST',headers:{authorization:actor,'content-type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  const root=(who=owner)=>plane.receive(who,{...WebChannelSource,text:'synthetic root',messageId:randomUUID()}).task.id;
  const startedChild=async(rootId:string)=>{
    await plane.tick(owner,rootId);
    const child=plane.spawnMockChild(owner,rootId,{requestId:randomUUID(),prompt:'synthetic child'})!.id;
    const approval=plane.get(owner,child)!.approval!;
    plane.approve(owner,child,{approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'});
    await plane.tick(owner,child);
    return child;
  };
  const oldRoot=root();
  assert.equal((await call(path,undefined,'')).status,401);
  assert.equal((await call(path,{depth:3,revision:0})).status,400);
  assert.equal((await call(path,{depth:1,revision:0})).status,200);
  assert.equal((await call(path,{depth:2,revision:0})).status,409);
  assert.deepEqual(await (await call(path,undefined,other.actor)).json(),{setting:{depth:2,revision:0},mockOnly:true});
  const fixedRoot=root(),otherRoot=root(other);
  assert.equal(db.get(owner,fixedRoot)?.childDepthLimit,1);
  assert.equal(db.get(other,otherRoot)?.childDepthLimit,undefined);
  assert.equal(db.get(owner,oldRoot)?.childDepthLimit,undefined);
  const child=await startedChild(fixedRoot),oldChild=await startedChild(oldRoot);
  assert.equal(db.get(owner,child)?.childDepthBlocked,true);
  assert.equal((await call('/v1/tasks/'+child+'/children',{requestId:randomUUID(),prompt:'forbidden nested'})).status,409);
  assert.equal((await call('/v1/tasks/'+oldChild+'/children',{requestId:randomUUID(),prompt:'allowed in older tree'})).status,201);
  assert.equal((await call(path,{depth:2,revision:1})).status,200);
  db.close();db=new Ledger(file);app=make();
  assert.equal(db.get(owner,child)?.childDepthBlocked,true);
  assert.equal((await call('/v1/tasks/'+child+'/children',{requestId:randomUUID(),prompt:'still forbidden after restart'})).status,409);
  assert.deepEqual(db.children(owner,child),[]);
  assert.equal(db.get(owner,root())?.childDepthLimit,undefined);
  app=make(false);
  assert.equal((await call(path)).status,404);
});

test('an owner can restrict templates for future Mock plans without rewriting drafts or bypassing confirmation',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-web-steps-')),file=join(dir,'ledger.sqlite');
  let db=new Ledger(file);
  t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
  const owner={tenant:'fixture',actor:'owner'},driver=new MockDriver();
  let plane!:ControlPlane;
  const make=()=>makeApp(plane=previewControlPlane(db,driver,'preview-mock',undefined,true),r=>{
    const actor=r.headers.get('authorization');return actor?{tenant:owner.tenant,actor}:undefined;
  });
  let app=make();
  const path='/v1/mock/web-step-setting',plans='/v1/mock/web-plans';
  const call=(p:string,body?:unknown,actor='owner')=>app.request(p,{
    method:body===undefined?'GET':'POST',headers:{authorization:actor,'content-type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  type View={plan:{id:string;revision:number;digest:string;rootTaskId?:string;
    steps:{id:string;enabled:boolean;node:string;label:string;available?:false}[]}};
  const draft=(requestId=randomUUID())=>({requestId,prompt:'synthetic template plan'});
  const prior=await (await call(plans,draft())).json() as View;
  assert.equal((await call(path,undefined,'')).status,401);
  assert.equal((await call(path,{allowed:[],revision:0})).status,400);
  assert.equal((await call(path,{allowed:['prepare','prepare'],revision:0})).status,400);
  assert.equal((await call(path,{allowed:['prepare'],revision:0})).status,200);
  assert.equal((await call(path,{allowed:['check'],revision:0})).status,409);
  assert.deepEqual(await (await call(path,undefined,'another')).json(),{
    setting:{allowed:['inspect','prepare','check'],revision:0},mockOnly:true,
  });
  const input=draft();
  const created=await call(plans,input);assert.equal(created.status,201);
  const {plan}=await created.json() as View;
  assert.deepEqual(plan.steps.map(({id,enabled,available})=>[id,enabled,available]),
    [['inspect',false,false],['prepare',true,undefined],['check',false,false]]);
  assert.deepEqual(await (await call(plans+'/'+prior.plan.id)).json(),{plan:prior.plan});
  assert.equal((await call(path,{allowed:['inspect','prepare','check'],revision:1})).status,200);
  db.close();db=new Ledger(file);app=make();
  const replay=await call(plans,input);
  assert.equal(replay.status,200);
  assert.deepEqual((await replay.json() as View).plan,plan);
  const forged=await call(plans+'/'+plan.id+'/edit',{
    revision:plan.revision,digest:plan.digest,
    choices:plan.steps.map(({id,node})=>({id,node,enabled:true})),
  });
  assert.equal(forged.status,400);
  assert.equal(driver.starts,0);
  assert.equal(db.webTasks(owner,'','all').length,0);
  const confirmed=await (await call(plans+'/'+plan.id+'/confirm',{
    revision:plan.revision,digest:plan.digest,requestId:randomUUID(),
  })).json() as View;
  const root=confirmed.plan.rootTaskId;assert.ok(root);
  assert.equal(db.children(owner,root)?.length,0);
  await plane.tick(owner,root);
  const tasks=db.children(owner,root);
  assert.equal(tasks?.length,1);
  assert.match(db.get(owner,String(tasks![0].id))?.text??'',/^Mock plan step prepare/);
  assert.equal(driver.starts,1);
});

test('a Web Mock tree limits distinct child admissions and steering without charging replays',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-web-budget-')),file=join(dir,'ledger.sqlite');
  let db=new Ledger(file);
  const devices=new MockDevices(':memory:'),driver=new MockDriver();
  t.after(async()=>{devices.close();db.close();await rm(dir,{recursive:true,force:true});});
  const owner={tenant:'fixture',actor:'owner'},other={...owner,actor:'another'};
  let plane!:ControlPlane;
  const make=()=>makeApp(plane=previewControlPlane(db,driver,'preview-mock',undefined,true),r=>{
    const actor=r.headers.get('authorization');return actor?{tenant:owner.tenant,actor}:undefined;
  },devices);
  let app=make();
  const settings='/v1/mock/web-action-setting';
  const request=(path:string,body?:unknown,actor='owner')=>app.request(path,{
    method:body===undefined?'GET':'POST',headers:{authorization:actor,'content-type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  const root=()=>plane.receive(owner,{...WebChannelSource,text:'synthetic task',messageId:randomUUID()}).task.id;
  const oldRoot=root();
  assert.equal((await request(settings,undefined,'')).status,401);
  assert.equal((await request(settings,{limit:31,revision:0})).status,400);
  assert.equal((await request(settings,{limit:2,revision:0})).status,200);
  assert.equal((await request(settings,{limit:3,revision:0})).status,409);
  assert.equal(db.webMockActionSetting(other).limit,30);
  const limited=root();
  assert.deepEqual(db.get(owner,oldRoot)?.mockActionBudget,{limit:30,used:0});
  await plane.tick(owner,limited);
  const children='/v1/tasks/'+limited+'/children',steering='/v1/tasks/'+limited+'/steering';
  const newChild={requestId:randomUUID(),prompt:'first action'};
  const first=await request(children,newChild);
  assert.equal(first.status,201);
  const {id:child}=await first.json() as {id:string};
  assert.equal((await request(children,newChild)).status,200);
  assert.deepEqual(db.get(owner,child)?.mockActionBudget,{limit:2,used:1});
  const steer={requestId:randomUUID(),text:'second action'};
  assert.equal((await request(steering,steer)).status,202);
  assert.equal((await request(steering,{...steer,requestId:randomUUID()})).status,409);
  assert.equal((await request(children,{...newChild,requestId:randomUUID()})).status,409);
  assert.equal(db.children(owner,limited)?.length,1);
  assert.deepEqual(db.get(owner,limited)?.mockActionBudget,{limit:2,used:2});
  assert.equal((await request(settings,{limit:30,revision:1})).status,200);
  db.close();db=new Ledger(file);app=make();
  assert.equal((await request(steering,steer)).status,200);
  assert.equal((await request(children,newChild)).status,200);
  assert.deepEqual(db.get(owner,limited)?.mockActionBudget,{limit:2,used:2});
  assert.equal(db.get(other,limited),undefined);
  assert.deepEqual(db.get(owner,root())?.mockActionBudget,{limit:30,used:0});
});

test('a confirmed Mock plan cannot admit more workers than its new tree can create',async t=>{
  const db=new Ledger(':memory:');t.after(()=>db.close());
  const owner={tenant:'fixture',actor:'owner'},driver=new MockDriver(),plane=previewControlPlane(db,driver,'preview-mock',undefined,true);
  const app=makeApp(plane,r=>r.headers.has('authorization')?owner:undefined);
  const post=(path:string,body:unknown)=>app.request(path,{method:'POST',headers:{authorization:'test','content-type':'application/json'},
    body:JSON.stringify(body)});
  const base='/v1/mock/web-plans';
  assert.equal((await post('/v1/mock/web-action-setting',{limit:1,revision:0})).status,200);
  const draft=await post(base,{requestId:randomUUID(),prompt:'synthetic planned action'});
  type View={plan:{id:string;revision:number;digest:string;steps:{id:string;node:string}[];rootTaskId?:string}};
  const {plan}=await draft.json() as View;
  const confirm=(value:View['plan'])=>post(base+'/'+plan.id+'/confirm',{
    revision:value.revision,digest:value.digest,requestId:randomUUID(),
  });
  assert.equal((await confirm(plan)).status,409);
  assert.equal(db.webTasks(owner,'','all').length,0);
  assert.equal(driver.starts,0);
  const edited=await post(base+'/'+plan.id+'/edit',{
    revision:plan.revision,digest:plan.digest,choices:plan.steps.map(({id,node},i)=>({id,node,enabled:i===0})),
  });
  assert.equal(edited.status,200);
  const result=await confirm((await edited.json() as View).plan);
  assert.equal(result.status,200);
  const root=(await result.json() as View).plan.rootTaskId;assert.ok(root);
  await plane.tick(owner,root);
  assert.equal(db.children(owner,root)?.length,1);
  assert.deepEqual(db.get(owner,root)?.mockActionBudget,{limit:1,used:1});
});

test('opted-in Web Mock watchdog records stop intent after three consecutive failures only for a known execution',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-web-watchdog-')),file=join(dir,'ledger.sqlite');
  let now=Date.now(),db=new Ledger(file,()=>now);
  t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
  const owner={tenant:'fixture',actor:'owner'},outside={tenant:'fixture',actor:'another'};
  class FailingMockDriver extends MockDriver{
    fail=false;
    stops=0;
    override async getStatus(id:string){if(this.fail)throw Error('synthetic observation failure');return super.getStatus(id);}
    override async requestCancel(id:string){this.stops++;await super.requestCancel(id);}
  }
  const driver=new FailingMockDriver();
  let plane!:ControlPlane;
  const make=()=>makeApp(plane=previewControlPlane(db,driver,'preview-mock',undefined,true),r=>{
    const actor=r.headers.get('authorization');return actor?{tenant:owner.tenant,actor}:undefined;
  });
  let app=make();
  const route='/v1/mock/web-watchdog-setting',request=(body?:unknown,actor='owner')=>app.request(route,{
    method:body===undefined?'GET':'POST',headers:{authorization:actor,'content-type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  const root=()=>plane.receive(owner,{...WebChannelSource,text:'synthetic root',messageId:randomUUID()}).task.id;
  const old=root();
  assert.equal((await request(undefined,'')).status,401);
  assert.deepEqual(await (await request()).json(),{setting:{enabled:false,revision:0},mockOnly:true});
  assert.equal((await request({enabled:true,revision:0})).status,200);
  assert.equal((await request({enabled:false,revision:0})).status,409);
  assert.deepEqual(db.webMockWatchdogSetting(outside),{enabled:false,revision:0});
  const protectedTask=root(),ambiguous=root();
  assert.equal((await request({enabled:false,revision:1})).status,200);
  await plane.tick(owner,old);
  await plane.tick(owner,protectedTask);
  const external=db.get(owner,protectedTask)?.externalId;assert.ok(external);
  assert.equal(db.begin(owner,ambiguous),true);
  for(let i=0;i<3;i++){db.deferRecovery(owner,old);db.deferRecovery(owner,ambiguous);}
  assert.equal(db.get(owner,old)?.state,'running');
  assert.equal(db.get(owner,ambiguous)?.state,'submitting');
  assert.equal(db.get(owner,ambiguous)?.mockWatchdogStopRequested,undefined);
  const tick=async()=>{now+=16_000;return plane.tick(owner,protectedTask);};
  driver.fail=true;
  assert.equal((await tick())?.state,'running');
  driver.fail=false;
  assert.equal((await tick())?.state,'running'); // success clears the first failure
  driver.fail=true;
  assert.equal((await tick())?.state,'running');
  assert.equal((await tick())?.state,'running');
  db.close();db=new Ledger(file,()=>now);app=make();
  const stopped=await tick();
  assert.equal(stopped?.state,'cancel_requested');
  assert.equal(stopped?.mockWatchdogStopRequested,true);
  assert.equal(driver.stops,0);
  assert.equal(db.receipts(owner).some(row=>String(row.id).startsWith(protectedTask)),false);
  driver.fail=false;
  assert.equal((await tick())?.state,'cancel_requested');
  assert.equal(driver.stops,1);
  driver.finish(external,'cancelled');
  assert.equal((await tick())?.state,'cancelled');
  assert.equal(db.get(owner,protectedTask)?.mockWatchdogStopRequested,true);
});
