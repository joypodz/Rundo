import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import type {PgDatabase,PgQueryResultHKT} from 'drizzle-orm/pg-core';
import {approvals} from '../src/schema/core.ts';
import {Conflict} from '../../../tests/helpers/server/data/index.ts';
import {importMockCoreTree,readMockCoreEvents,verifyMockCoreTree} from '../../../tests/helpers/server/data/core-mock-import.ts';
import {postgresArtifactMigration} from '../../../tests/helpers/server/data/postgres-artifacts.ts';
import {PostgresChildren} from '../../../tests/helpers/server/data/postgres-children.ts';
import {PostgresMockCoreSource} from '../../../tests/helpers/server/data/postgres-core-mock-source.ts';
import {PostgresExecutionRepository} from '../../../tests/helpers/server/data/postgres-execution.ts';
import {PostgresIntake,postgresIntakeMigration} from '../../../tests/helpers/server/data/postgres-intake.ts';
import type {Queryable} from '../src/postgres/queryable.ts';

export async function proveNativeMockCoreSource<T extends PgQueryResultHKT>(
  writer:Queryable,reader:Queryable,destination:PgDatabase<T>,
){
  await writer.query(postgresIntakeMigration+postgresArtifactMigration,[]);
  await reader.query('SET default_transaction_read_only=on',[]);
  const mode=await reader.query<{default_transaction_read_only:string}>('SHOW default_transaction_read_only',[]);
  assert.deepEqual(mode.rows,[{default_transaction_read_only:'on'}]);
  const intake=new PostgresIntake(writer),execution=new PostgresExecutionRepository(writer);
  const children=new PostgresChildren(writer),source=new PostgresMockCoreSource(reader);
  const owner={tenant:'core-pg-fixture',actor:'fixture-owner'},foreign={...owner,actor:'foreign-fixture'};
  const event={channel:'cli' as const,installation:'fixture',thread:'unused-private-thread',
    messageId:randomUUID(),text:'unused-private-prompt'};
  const root=(await intake.receive(owner,event,'preview-mock',60_000)).task;
  const gate=root.approval!;
  await execution.decideApproval(owner,root.id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
  assert.equal(await execution.begin(owner,root.id),true);
  const originalId=randomUUID();
  await execution.attach(owner,root.id,originalId);
  const child=(await children.spawn(owner,root.id,{requestId:randomUUID(),prompt:'unused-private-child'},'preview-mock'))!.id;
  const unsupported=(await intake.receive(owner,{...event,messageId:randomUUID()},'not-the-mock')).task.id;
  assert.equal(await source.mockCoreTreeSnapshot(owner,unsupported),undefined);
  assert.equal(await source.mockCoreTreeSnapshot(foreign,root.id),undefined);
  assert.equal(await source.mockCoreTreeSnapshot(owner,child),undefined);
  const snapshot=await source.mockCoreTreeSnapshot(owner,root.id);
  assert.ok(snapshot?.length===2);
  assert.deepEqual(snapshot.map(({parentId})=>parentId),[null,root.id]);
  assert.doesNotMatch(JSON.stringify(snapshot),/unused-private|core-pg-fixture|fixture-owner/);
  assert.ok(!JSON.stringify(snapshot).includes(originalId));
  assert.ok(!JSON.stringify(snapshot).includes(gate.actionDigest));
  // A corrupted cross-owner child link must not be silently omitted.
  await writer.query('UPDATE rundo_tasks SET actor=$2 WHERE id=$1',[child,foreign.actor]);
  try{await assert.rejects(source.mockCoreTreeSnapshot(owner,root.id),Conflict);}
  finally{await writer.query('UPDATE rundo_tasks SET actor=$2 WHERE id=$1',[child,owner.actor]);}

  // The fixture writer does this only to prove that an overfull history is rejected, not silently truncated.
  await writer.query(`INSERT INTO rundo_task_trace(task_id,seq,kind,state)
    SELECT $1,i,'state','running' FROM generate_series(100,150) i`,[root.id]);
  try{await assert.rejects(source.mockCoreTreeSnapshot(owner,root.id),Conflict);}
  finally{await writer.query('DELETE FROM rundo_task_trace WHERE task_id=$1 AND seq>=100',[root.id]);}

  const key=randomBytes(32);
  try{
    const options={enabled:true as const,key};
    const imported=await importMockCoreTree(destination,source,owner,root.id,options);
    assert.ok(imported&&!imported.duplicate);
    assert.equal(imported.sessions,2);
    assert.equal((await importMockCoreTree(destination,source,owner,root.id,options))?.duplicate,true);
    const summary={matched:true,sessions:2,events:imported.events};
    assert.deepEqual(await verifyMockCoreTree(destination,source,owner,root.id,options),summary);
    assert.deepEqual(await readMockCoreEvents(destination,owner,imported.rootSessionId,options),snapshot[0].events);
    assert.deepEqual(await readMockCoreEvents(destination,foreign,imported.rootSessionId,options),[]);
    assert.deepEqual(await destination.select().from(approvals),[]);
    assert.deepEqual(await source.mockCoreTreeSnapshot(owner,root.id),snapshot);

    // Authorized synthetic mutation on the fixture writer simulates a race between the two reads.
    let reads=0;
    const changing={async mockCoreTreeSnapshot(who:typeof owner,id:string){
      if(++reads===2)await execution.flagCancel(owner,root.id);
      return source.mockCoreTreeSnapshot(who,id);
    }};
    await assert.rejects(verifyMockCoreTree(destination,changing,owner,root.id,options),Conflict);
    assert.equal(reads,2);
    assert.equal((await execution.get(owner,root.id))?.state,'cancel_requested');
    await assert.rejects(importMockCoreTree(destination,source,owner,root.id,options),Conflict);
    return {sessions:summary.sessions,events:summary.events};
  }finally{key.fill(0);}
}
