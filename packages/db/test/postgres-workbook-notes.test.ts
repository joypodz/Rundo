import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {Conflict} from '../../../tests/helpers/server/data/index.ts';
import {postgresIntakeMigration} from '../../../tests/helpers/server/data/postgres-intake.ts';
import {PostgresWorkbookNotes,postgresWorkbookNoteMigration} from '../../../tests/helpers/server/data/postgres-workbook-notes.ts';

test('optional PostgreSQL Mock notes retain exact private scope and rollback failed slot reservations',async t=>{
  const pg=new PGlite();
  t.after(()=>pg.close());
  const notes=new PostgresWorkbookNotes(pg),anotherRepository=new PostgresWorkbookNotes(pg);
  await pg.exec(postgresIntakeMigration+postgresWorkbookNoteMigration);
  const id=randomUUID(),other=randomUUID(),external=randomUUID(),wrongDriver=randomUUID();
  const owner={tenant:'fixture',actor:'owner'},stranger={...owner,actor:'other'},outside={...owner,tenant:'other'};
  for(const [task,channel,driver,isExternal] of [
    [id,'web','preview-mock',false],[other,'web','preview-mock',false],
    [external,'slack','preview-mock',true],[wrongDriver,'web','fixture-driver',false],
  ] as const){
    await pg.query(`INSERT INTO rundo_tasks
      (id,tenant,actor,channel,installation,thread,text,driver_id,external_source)
      VALUES($1,$2,$3,$4,'test','thread','Mock task',$5,$6)`,[task,owner.tenant,owner.actor,channel,driver,isExternal]);
  }
  const digest='a'.repeat(64),modified='b'.repeat(64),input={requestId:randomUUID(),cell:'A1',note:'synthetic private note'};
  assert.equal(await notes.mayAnnotateMockWorkbook(owner,id),true);
  assert.deepEqual(await notes.mockWorkbookNotes(owner,id,digest),[]);
  for(const [actor,task] of [[stranger,id],[outside,id],[owner,external],[owner,wrongDriver]] as const){
    assert.equal(await notes.mayAnnotateMockWorkbook(actor,task),false);
    assert.equal(await notes.mockWorkbookNotes(actor,task,digest),undefined);
    assert.equal(await notes.writeMockWorkbookNote(actor,task,digest,input),undefined);
  }
  const attempts=await Promise.all([notes,anotherRepository].map(repository=>repository.writeMockWorkbookNote(owner,id,digest,input)));
  assert.deepEqual(attempts.map(entry=>entry?.duplicate).sort(),[false,true]);
  await assert.rejects(notes.writeMockWorkbookNote(owner,id,modified,input),Conflict);
  await assert.rejects(notes.writeMockWorkbookNote(owner,id,digest,{...input,note:'changed'}),Conflict);
  await assert.rejects(notes.writeMockWorkbookNote(owner,id,digest,{...input,requestId:randomUUID(),cell:'Q1'}));
  await pg.exec(postgresWorkbookNoteMigration); // Reopening does not reset the counter or the notes.
  assert.deepEqual(await anotherRepository.mockWorkbookNotes(owner,id,digest),[{cell:'A1',note:input.note}]);
  assert.deepEqual(await notes.mockWorkbookNotes(owner,other,digest),[]);
  assert.deepEqual(await notes.mockWorkbookNotes(owner,id,modified),[]);
  const filled=await Promise.allSettled(Array.from({length:34},(_,i)=>
    (i%2?notes:anotherRepository).writeMockWorkbookNote(owner,id,modified,{...input,requestId:randomUUID()})));
  assert.equal(filled.filter(result=>result.status==='fulfilled').length,31);
  assert.ok(filled.filter(result=>result.status==='rejected').every(result=>result.reason instanceof Conflict));
  assert.equal((await notes.mockWorkbookNotes(owner,id,modified))?.length,31);
  assert.deepEqual(await notes.writeMockWorkbookNote(owner,id,digest,input),{duplicate:true});
  assert.deepEqual((await pg.query('SELECT workbook_note_slots AS slots FROM rundo_tasks WHERE id=$1',[id])).rows,[{slots:32}]);
});
