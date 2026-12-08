import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {drizzle} from 'drizzle-orm/pglite';
import {migrate} from 'drizzle-orm/pglite/migrator';
import {Conflict,Ledger} from '../src/index.ts';
import {importMockCoreTree,readMockCoreEvents} from '../src/core-mock-import.ts';
import {approvals,sessionEvents,sessions,users} from '../src/core-schema.ts';

test('explicit Mock proof maps parent and child traces without moving real data or runtime approvals',async t=>{
  const source=new Ledger(':memory:'),engine=new PGlite();
  t.after(()=>source.close());t.after(()=>engine.close());
  const core=drizzle(engine);
  await migrate(core,{migrationsFolder:fileURLToPath(new URL('../drizzle/core/',import.meta.url)),
    migrationsSchema:'rundo_core_v18_migrations'});
  const owner={tenant:'fixture-tenant',actor:'fixture-owner'},stranger={...owner,actor:'other'};
  const fixture={channel:'web' as const,installation:'fixture',thread:'fixture-private-thread',
    messageId:randomUUID(),text:'fixture private prompt'};
  const root=source.receive(owner,fixture,'preview-mock',60_000).task;
  const a=root.approval!;
  source.decideApproval(owner,root.id,{approvalId:a.id,actionDigest:a.actionDigest,decision:'approve'});
  source.begin(owner,root.id);source.attach(owner,root.id,randomUUID());
  const {id:child}=source.spawnChild(owner,root.id,{requestId:randomUUID(),prompt:'fixture private child'},'preview-mock')!;
  const childGate=source.get(owner,child)!.approval!;
  source.decideApproval(owner,child,{approvalId:childGate.id,actionDigest:childGate.actionDigest,decision:'approve'});
  source.begin(owner,child);source.attach(owner,child,randomUUID());
  const {id:grandchild}=source.spawnChild(owner,child,{requestId:randomUUID(),prompt:'fixture private grandchild'},'preview-mock')!;
  const external=source.receive(owner,{...fixture,messageId:randomUUID(),channel:'slack'},'preview-mock',undefined,true).task;
  const wrongDriver=source.receive(owner,{...fixture,messageId:randomUUID()},'fixture-driver').task;
  const options={enabled:true as const,key:randomBytes(32)};
  await assert.rejects(importMockCoreTree(core,source,owner,root.id,{...options,enabled:false as never}),/未启用/);
  for(const [actor,id] of [[stranger,root.id],[owner,child],[owner,external.id],[owner,wrongDriver.id]] as const)
    assert.equal(await importMockCoreTree(core,source,actor,id,options),undefined);
  assert.deepEqual(await core.select().from(users),[]);
  const snapshot=source.mockCoreTreeSnapshot(owner,root.id)!;
  // Force a failure after both the owner and root would have been inserted.
  await engine.exec('ALTER TABLE rundo_core_v18.sessions ADD CONSTRAINT fixture_fail_child CHECK(depth=0)');
  await assert.rejects(importMockCoreTree(core,source,owner,root.id,options));
  assert.deepEqual(await core.select().from(users),[]);
  assert.deepEqual(await core.select().from(sessions),[]);
  assert.deepEqual(await core.select().from(sessionEvents),[]);
  await engine.exec('ALTER TABLE rundo_core_v18.sessions DROP CONSTRAINT fixture_fail_child');
  const batches=await Promise.all([0,1].map(()=>importMockCoreTree(core,source,owner,root.id,options)));
  assert.deepEqual(batches.map(value=>value?.duplicate).sort(),[false,true]);
  const imported=batches[0]!;
  assert.equal(imported.sessions,3);
  const stored=await core.select().from(sessions);
  const importedRoot=stored.find(row=>row.depth===0),importedChild=stored.find(row=>row.depth===1),
    importedGrandchild=stored.find(row=>row.depth===2);
  assert.equal(importedRoot?.id,imported.rootSessionId);
  assert.equal(importedChild?.parentSessionId,importedRoot?.id);
  assert.equal(importedGrandchild?.parentSessionId,importedChild?.id);
  assert.equal(importedChild?.status,'running');
  assert.equal(importedGrandchild?.status,'waiting_approval');
  assert.equal(stored.every(row=>row.userId===importedRoot?.userId&&row.mode==='readonly'),true);
  const history=await readMockCoreEvents(core,owner,imported.rootSessionId,options);
  assert.deepEqual(history,snapshot[0]!.events);
  assert.deepEqual(await readMockCoreEvents(core,stranger,imported.rootSessionId,options),[]);
  assert.deepEqual(await readMockCoreEvents(core,owner,imported.rootSessionId,{...options,key:randomBytes(32)}),[]);
  assert.equal((await core.select().from(approvals)).length,0);
  const dumped=JSON.stringify([stored,await core.select().from(sessionEvents),await core.select().from(users)]);
  for(const privateValue of [root.id,child,grandchild,owner.actor,owner.tenant,fixture.thread,fixture.text,a.actionDigest])
    assert.ok(!dumped.includes(privateValue));
  assert.deepEqual(source.mockCoreTreeSnapshot(owner,root.id),snapshot);
  const changed={mockCoreTreeSnapshot:()=>snapshot.slice(0,1)};
  await assert.rejects(importMockCoreTree(core,changed,owner,root.id,options),Conflict);
  const bad={mockCoreTreeSnapshot:()=>[{...snapshot[0]!,events:[{...snapshot[0]!.events[0]!,seq:3}]}]};
  await assert.rejects(importMockCoreTree(core,bad,owner,root.id,options),Conflict);
  assert.equal((await core.select().from(sessionEvents)).length,imported.events);
});
