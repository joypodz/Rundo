import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import {Ledger} from '../packages/db/src/index.ts';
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
