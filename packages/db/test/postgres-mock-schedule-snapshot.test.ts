import assert from 'node:assert/strict';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {PostgresMockScheduleSnapshots,postgresMockScheduleSnapshotMigration} from '../../../tests/helpers/server/data/postgres-mock-schedule-snapshot.ts';

const sampleId=(i:number)=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');
const who={tenant:'fixture-tenant',actor:'fixture-owner'};

test('PostgreSQL synthetic schedule snapshot is read-only scoped, bounded, ordered and expiry-aware',async t=>{
  const db=new PGlite();t.after(()=>db.close());
  await db.exec(postgresMockScheduleSnapshotMigration);
  await db.exec(postgresMockScheduleSnapshotMigration);
  const insert=(id:number,tenant:string,actor:string,state:string,issued:number,capture:number,expires:number)=>
    db.query('INSERT INTO rundo_mock_schedule_snapshots VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [sampleId(id),tenant,actor,'observe',state,issued,2,capture,expires]);
  await insert(1,who.tenant,who.actor,'scheduled',0,100,110);
  await insert(2,who.tenant,who.actor,'complete',2,100,180);
  await insert(3,who.tenant,'fixture-foreign-actor','scheduled',1,100,180);
  await insert(4,'fixture-foreign-tenant',who.actor,'scheduled',1,100,180);
  await insert(5,who.tenant,who.actor,'scheduled',0,150,180);
  let now=110;
  const repo=new PostgresMockScheduleSnapshots(db,()=>now);
  assert.deepEqual(await repo.list(who),{v:1,mockOnly:true,readOnly:true,executable:false,hasMore:false,snapshots:[
    {id:sampleId(1),mode:'observe',state:'scheduled',issuedRuns:0,maxRuns:2,expired:true},
    {id:sampleId(2),mode:'observe',state:'complete',issuedRuns:2,maxRuns:2,expired:false},
  ]});
  assert.deepEqual((await repo.list({...who,actor:'someone-else'})).snapshots,[]);
  await assert.rejects(insert(2,who.tenant,who.actor,'scheduled',0,100,120));
  await assert.rejects(insert(6,who.tenant,who.actor,'complete',1,100,120));
  for(let i=10;i<28;i++)await insert(i,who.tenant,who.actor,'stopped',0,101,160);
  const full=await repo.list(who);
  assert.equal(full.hasMore,true);
  assert.deepEqual(full.snapshots.map(row=>row.id),Array.from({length:16},(_,i)=>sampleId(i+10)));
  assert.doesNotMatch(JSON.stringify(full),/fixture-tenant|fixture-owner|captured_at|expires_at/);
  now=155;
  const later=await repo.list(who);
  assert.equal(later.snapshots[0]?.id,sampleId(5));
  // Viewing an expired snapshot is not a state transition.
  assert.equal((await db.query<{state:string}>('SELECT state FROM rundo_mock_schedule_snapshots WHERE id=$1',[sampleId(1)])).rows[0]?.state,'scheduled');
});
