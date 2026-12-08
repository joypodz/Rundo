import {previewControlPlane} from '../tests/helpers/server/preview-control-plane.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {Ledger} from '../packages/db/src/index.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';

const owner={tenant:'test',actor:'owner'};
const request={requestId:randomUUID(),mode:'readonly',intervalSeconds:5,maxRuns:2,prompt:'private synthetic work'} as const;

test('schedule intake is atomic and bound to live readonly Mock; restart never floods missed intervals',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-schedule-')),file=join(dir,'ledger.sqlite');
  let now=1000,db=new Ledger(file,()=>now);
  const raw=new DatabaseSync(file);
  t.after(async()=>{raw.close();db.close();await rm(dir,{recursive:true,force:true});});
  const first=db.createMockSchedule(owner,request).schedule;
  assert.equal(first.nextAt,6000);
  assert.equal(db.createMockSchedule(owner,request).duplicate,true);
  assert.throws(()=>db.createMockSchedule(owner,{...request,maxRuns:3}),/不同请求/);
  assert.deepEqual(db.mockSchedules({...owner,actor:'foreign'}),[]);
  assert.equal(db.stopMockSchedule({...owner,actor:'foreign'},first.id),undefined);
  assert.doesNotMatch(JSON.stringify(db.mockSchedules(owner)),/private synthetic work/);
  assert.equal(db.tickMockSchedules(),0);
  raw.exec(`CREATE TRIGGER fixture_schedule_write_error BEFORE UPDATE OF issued_runs ON mock_schedules BEGIN
    SELECT RAISE(ABORT,'fixture settlement failed');END;`);
  now=6000;
  assert.throws(()=>db.tickMockSchedules(),/fixture settlement failed/);
  assert.equal(db.receipts(owner,'accepted').length,0);
  raw.exec('DROP TRIGGER fixture_schedule_write_error');
  assert.equal(db.tickMockSchedules(900_000),1);
  const issued=db.mockSchedules(owner)[0];
  assert.ok(issued.lastTaskId);
  assert.equal(db.get(owner,issued.lastTaskId)?.approval?.state,'pending');
  db.close();db=new Ledger(file,()=>now);
  now=55_000;
  assert.equal(db.tickMockSchedules(),0); // Still awaiting the first occurrence; do not stack work.
  const driver=new MockDriver(),plane=previewControlPlane(db,driver,'preview-mock',undefined,true);
  const approval=db.get(owner,issued.lastTaskId)!.approval!;
  plane.approve(owner,issued.lastTaskId,{approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'});
  const running=await plane.tick(owner,issued.lastTaskId);
  assert.ok(running?.externalId);
  assert.equal(plane.spawnMockChild(owner,running.id,{requestId:randomUUID(),prompt:'no child'}),undefined);
  assert.equal(plane.submitMockSteer(owner,running.id,randomUUID(),'no steering'),undefined);
  driver.finish(running.externalId);
  assert.equal((await plane.tick(owner,running.id))?.state,'succeeded');
  assert.equal(db.tickMockSchedules(),1);
  const closed=db.mockSchedules(owner)[0];
  assert.equal(closed.state,'complete');
  assert.equal(closed.issuedRuns,2);
  assert.notEqual(closed.lastTaskId,issued.lastTaskId);
  assert.equal(db.tickMockSchedules(),0);
  assert.equal(db.receipts(owner,'accepted').length,2);
  assert.equal(db.deliveryStatus(owner,running.id+':terminal'),undefined);

  const pending=db.createMockSchedule(owner,{...request,requestId:randomUUID()}).schedule;
  assert.equal(db.stopMockSchedule(owner,pending.id)?.state,'stopped');
  now+=10_000;
  assert.equal(db.tickMockSchedules(),0);
});

test('schedule API requires auth, explicit enablement, and an unspoofable intake namespace',async t=>{
  const db=new Ledger(':memory:');t.after(()=>db.close());
  const auth=(r:Request)=>r.headers.get('authorization')==='fixture'?owner:undefined;
  const plane=previewControlPlane(db,new MockDriver(),'preview-mock',undefined,true);
  const enabled=makeApp(plane,auth,undefined,undefined,undefined,false,undefined,false,true);
  const disabled=makeApp(plane,auth);
  const path='/v1/mock/schedules';
  const headers={authorization:'fixture','content-type':'application/json'};
  const post=(x:unknown)=>enabled.request(path,{method:'POST',headers,body:JSON.stringify(x)});
  assert.equal((await enabled.request(path)).status,401);
  assert.equal((await disabled.request(path,{headers})).status,404);
  assert.equal((await post({...request,mode:'interactive'})).status,400);
  assert.equal((await post(request)).status,201);
  assert.equal((await post(request)).status,200);
  const injection=await enabled.request('/v1/tasks',{method:'POST',headers,body:JSON.stringify({
    channel:'cli',installation:'rundo-mock-schedule',thread:'spoofed',messageId:'spoofed',text:'synthetic attempt',
  })});
  assert.equal(injection.status,409);
});

test('Observe commits proposals atomically across restart, without admitting tasks or exposing another owner',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-observe-')),file=join(dir,'ledger.sqlite');
  let now=1000,db=new Ledger(file,()=>now);
  const raw=new DatabaseSync(file);
  t.after(async()=>{raw.close();db.close();await rm(dir,{recursive:true,force:true});});
  const observe={...request,mode:'observe' as const,requestId:randomUUID()};
  const s=db.createMockSchedule(owner,observe).schedule;
  assert.equal(s.mode,'observe');
  assert.throws(()=>db.createMockSchedule(owner,{...observe,mode:'readonly'}),/不同请求/);
  raw.exec(`CREATE TRIGGER fixture_observe_write_error BEFORE UPDATE OF issued_runs ON mock_schedules BEGIN
    SELECT RAISE(ABORT,'fixture observation failed');END;`);
  now=6000;
  assert.throws(()=>db.tickMockSchedules(),/fixture observation failed/);
  assert.deepEqual(db.mockObserveProposals(owner).proposals,[]);
  raw.exec('DROP TRIGGER fixture_observe_write_error');
  assert.equal(db.tickMockSchedules(),1);
  assert.equal(db.tickMockSchedules(),0);
  assert.equal(db.mockSchedules(owner)[0].lastTaskId,null);
  assert.deepEqual(db.receipts(owner,'accepted'),[]);
  db.close();db=new Ledger(file,()=>now);
  now=90000;
  assert.equal(db.tickMockSchedules(),1);
  assert.equal(db.tickMockSchedules(),0);
  const proposals=db.mockObserveProposals(owner);
  assert.equal(proposals.executed,false);
  assert.equal(proposals.proposals.length,2);
  assert.ok(proposals.proposals.every(p=>p.scheduleId===s.id&&p.suggestion===observe.prompt));
  const id=String(proposals.proposals[0].id);
  const other={...owner,actor:'other'};
  assert.deepEqual(db.mockObserveProposals(other).proposals,[]);
  assert.equal(db.dismissMockObserveProposal(other,id),false);
  assert.equal(db.dismissMockObserveProposal(owner,id),true);
  assert.equal(db.dismissMockObserveProposal(owner,id),true);
  assert.equal(db.mockObserveProposals(owner).proposals.length,1);
  assert.deepEqual(db.receipts(owner,'accepted'),[]);
});
