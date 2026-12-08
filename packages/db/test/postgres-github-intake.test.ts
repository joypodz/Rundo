import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {Conflict} from '../src/index.ts';
import {PostgresExecutionRepository} from '../src/postgres-execution.ts';
import {PostgresIntake,postgresIntakeMigration} from '../src/postgres-intake.ts';

test('PostgreSQL GitHub fixture keeps alias, original issue, task and gate in the same transaction',async t=>{
  const pg=new PGlite();t.after(()=>pg.close());
  await pg.exec(postgresIntakeMigration);
  const who={tenant:'localhost-proof',actor:'owner'},intake=new PostgresIntake(pg),exec=new PostgresExecutionRepository(pg);
  const event={channel:'github',installation:'github-fixture',thread:'github-71001:41',messageId:'comment-75001',
    text:'synthetic-only work'} as const;
  const delivery=randomUUID(),alternate=randomUUID();
  const results:boolean[]=[];
  const connect=async()=>({query:pg.query.bind(pg),release(destroy=false){results.push(destroy);}});
  await assert.rejects(intake.receive(who,event,'preview-mock',undefined,true),Conflict);
  await assert.rejects(intake.receiveMockGitHub(who,event,delivery,0,connect),Conflict);
  assert.deepEqual(results,[]);
  // Fail at the last insert, after the task, gate and accepted receipt were written.
  await pg.exec('ALTER TABLE rundo_mock_github_deliveries ADD CONSTRAINT fixture_rollback CHECK(false)');
  await assert.rejects(intake.receiveMockGitHub(who,event,delivery,300_000,connect));
  for(const table of ['rundo_tasks','rundo_inbox','rundo_approvals','rundo_task_receipts','rundo_mock_github_deliveries'])
    assert.deepEqual((await pg.query('SELECT 1 FROM '+table)).rows,[]);
  await pg.exec('ALTER TABLE rundo_mock_github_deliveries DROP CONSTRAINT fixture_rollback');
  const original=await intake.receiveMockGitHub(who,event,delivery,300_000,connect);
  assert.equal(original.duplicate,false);
  assert.equal(original.task.approval?.state,'pending');
  assert.equal(await exec.begin(who,original.task.id),false);
  const alias=await intake.receiveMockGitHub(who,event,alternate,300_000,connect);
  assert.equal(alias.duplicate,true);assert.equal(alias.task.id,original.task.id);
  await assert.rejects(intake.receiveMockGitHub(who,{...event,messageId:'comment-75002'},alternate,300_000,connect),Conflict);
  await assert.rejects(intake.receiveMockGitHub(who,{...event,thread:'github-71001:42'},randomUUID(),300_000,connect),Conflict);
  await assert.rejects(intake.receiveMockGitHub({...who,actor:'other'},event,delivery,300_000,connect),Conflict);
  await pg.exec(postgresIntakeMigration);
  const reopened=await new PostgresIntake(pg).receiveMockGitHub(who,event,delivery,300_000,connect);
  assert.equal(reopened.task.id,original.task.id);assert.equal(reopened.duplicate,true);
  assert.equal((await pg.query('SELECT task_id FROM rundo_mock_github_deliveries')).rows.length,2);
  assert.ok(results.length>=6&&results.every(event=>event===false));
});
