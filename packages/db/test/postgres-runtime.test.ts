import assert from 'node:assert/strict';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {PostgresRuntimeRepository,postgresRuntimeMigration} from '../src/postgres-runtime.ts';

const owner={tenant:'fixture',actor:'owner'},other={tenant:'fixture',actor:'other'};
const first={channel:'web',installation:'runtime',thread:'direct',messageId:'one',text:'synthetic local input'} as const;

test('PostgreSQL production storage claims once and persists scoped confirmation without preview tables',async t=>{
  const pg=new PGlite();
  t.after(()=>pg.close());
  await pg.exec(postgresRuntimeMigration);
  await pg.exec(postgresRuntimeMigration);
  let clock=1000;
  const store=new PostgresRuntimeRepository(pg,()=>clock);
  const {task}=await store.receive(owner,first,'local-acp',100);
  const review=task.approval;
  assert.equal(review.state,'pending');
  assert.equal(await store.get(other,task.id),undefined);
  assert.equal((await store.receive(owner,first,'local-acp')).duplicate,true);
  await assert.rejects(store.receive(other,first,'local-acp'));
  assert.equal(await store.begin(owner,task.id),false);
  assert.equal(await store.decideApproval(other,task.id,{approvalId:review.id,actionDigest:review.actionDigest,decision:'approve'}),undefined);
  await store.decideApproval(owner,task.id,{approvalId:review.id,actionDigest:review.actionDigest,decision:'approve'});
  const claims=await Promise.all([store.begin(owner,task.id),store.begin(owner,task.id)]);
  assert.deepEqual(claims.sort(),[false,true]);
  assert.equal(await store.appendOutput(owner,task.id,'attached-one','m1','synthetic chunk'),true);
  assert.deepEqual(await store.readOutput(owner,task.id,0),[]);
  await store.flagCancel(owner,task.id);
  await store.attach(owner,task.id,'attached-one');
  const restarted=new PostgresRuntimeRepository(pg,()=>clock);
  assert.deepEqual(await restarted.readOutput(owner,task.id,0),[{seq:1,messageId:'m1',text:'synthetic chunk'}]);
  assert.deepEqual(await restarted.readOutput(other,task.id,0),[]);
  assert.equal((await restarted.due('local-acp')).length,1);
  assert.equal((await restarted.get(owner,task.id))?.state,'cancel_requested');
  await restarted.finish(owner,task.id,'untrusted',{state:'succeeded',summary:'incorrect'});
  assert.equal((await restarted.get(owner,task.id))?.state,'cancel_requested');
  await restarted.finish(owner,task.id,'attached-one',{state:'cancelled'});
  assert.equal((await restarted.get(owner,task.id))?.state,'cancelled');
  assert.deepEqual((await pg.query<{tablename:string}>("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows
    .map(row=>row.tablename).sort(),['rundo_runtime_approvals','rundo_runtime_clock','rundo_runtime_output','rundo_runtime_tasks']);

  const next=(await store.receive(owner,{...first,messageId:'two'},'local-acp',100)).task;
  await store.decideApproval(owner,next.id,{approvalId:next.approval.id,actionDigest:next.approval.actionDigest,decision:'approve'});
  clock=1100;
  assert.equal(await store.begin(owner,next.id),false);
  clock=1001;
  assert.equal(await store.begin(owner,next.id),false);
  assert.equal((await store.get(owner,next.id))?.approval.state,'expired');
});
