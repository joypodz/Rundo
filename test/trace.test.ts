import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Ledger } from '../packages/db/src/index.ts';
import { MockDriver } from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import { ControlPlane } from '../tests/helpers/server/legacy-preview/control-plane.ts';
import { makeApp } from '../tests/helpers/server/legacy-preview/app.ts';

const owner={tenant:'team',actor:'owner'};
const event={channel:'cli',installation:'preview',thread:'original',messageId:'one',text:'private prompt'} as const;

test('trace follows committed approval and execution state, including after restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-trace-')),path=join(dir,'ledger.sqlite');
  let ledger=new Ledger(path);
  t.after(async()=>{ledger.close();await rm(dir,{recursive:true,force:true});});
  const driver=new MockDriver(),plane=new ControlPlane(ledger,driver,'mock',()=>60_000);
  const {task}=plane.receive(owner,event);
  plane.receive(owner,event);
  const gate=task.approval!;
  const decision={approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'};
  plane.approve(owner,task.id,decision);
  plane.approve(owner,task.id,decision);
  const started=(await plane.tick(owner,task.id))!;
  await plane.cancel(owner,task.id);
  driver.finish(started.externalId!,'succeeded');
  await plane.tick(owner,task.id);
  ledger.close();
  ledger=new Ledger(path);
  const app=makeApp(new ControlPlane(ledger,driver,'mock'),req=>{
    const auth=req.headers.get('authorization');
    return auth==='owner'?owner:auth==='other'?{...owner,actor:'other'}:auth==='outside'?{...owner,tenant:'outside'}:undefined;
  });
  const url='/v1/tasks/'+task.id+'/trace';
  assert.equal((await app.request(url)).status,401);
  for(const authorization of ['other','outside'])
    assert.equal((await app.request(url,{headers:{authorization}})).status,404);
  const request=(after:string)=>app.request(url+'?after='+encodeURIComponent(after),{headers:{authorization:'owner'}});
  for(const cursor of ['-1','01','Infinity','9007199254740992'])
    assert.equal((await request(cursor)).status,400);
  const full=await request('0');
  assert.equal(full.status,200);
  assert.equal(full.headers.get('Cache-Control'),'no-store');
  assert.deepEqual(await full.json(),{events:[
    {seq:1,kind:'state',state:'queued'},{seq:2,kind:'approval',state:'pending'},
    {seq:3,kind:'approval',state:'approved'},{seq:4,kind:'state',state:'submitting'},
    {seq:5,kind:'state',state:'running'},{seq:6,kind:'state',state:'cancel_requested'},
    {seq:7,kind:'state',state:'succeeded'},
  ],nextAfter:7,hasMore:false});
  assert.deepEqual(await (await request('6')).json(),{
    events:[{seq:7,kind:'state',state:'succeeded'}],nextAfter:7,hasMore:false});
  assert.deepEqual(await (await request('7')).json(),{events:[],nextAfter:7,hasMore:false});
});

test('legacy tasks acquire one snapshot, not a fabricated history',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-trace-migration-')),path=join(dir,'ledger.sqlite');
  let ledger=new Ledger(path);
  t.after(async()=>{ledger.close();await rm(dir,{recursive:true,force:true});});
  const {task}=ledger.receive(owner,event,'mock');
  ledger.begin(owner,task.id);
  ledger.close();
  const raw=new DatabaseSync(path);
  raw.exec(`DROP TRIGGER trace_task_created; DROP TRIGGER trace_task_state;
    DROP TRIGGER trace_approval_created; DROP TRIGGER trace_approval_state; DROP TABLE task_trace;
    PRAGMA application_id=0; PRAGMA user_version=0;`);
  raw.close();
  ledger=new Ledger(path);
  ledger.attach(owner,task.id,'provider-id');
  ledger.close();
  ledger=new Ledger(path);
  assert.deepEqual(ledger.trace(owner,task.id,0).map(row=>({...row})),[
    {seq:1,kind:'snapshot',state:'submitting'},{seq:2,kind:'state',state:'running'},
  ]);
});
