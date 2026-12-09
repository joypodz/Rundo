import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {createRequire} from 'node:module';
import {postgresIntakeMigration,PostgresIntake} from '../tests/helpers/server/data/postgres-intake.ts';
import type {Queryable} from '../packages/db/src/postgres/queryable.ts';

const dir=process.argv[2];
if(!dir)throw Error('用法：node scripts/postgres-intake-proof.ts <测试依赖安装目录>');
const {PGlite}=createRequire(resolve(dir,'package.json'))('@electric-sql/pglite') as {
  PGlite:new()=>Queryable&{exec(sql:string):Promise<unknown>;close():Promise<void>};
};
const db=new PGlite();
try{
  await db.exec(postgresIntakeMigration);
  const now=1_800_000_000_000;
  const repo=new PostgresIntake(db,()=>now);
  const who={tenant:'one',actor:'owner'};
  const local={channel:'cli',installation:'fixture',thread:'original',messageId:'one',text:'fixture'} as const;
  const requests=await Promise.all([repo.receive(who,local,'fixture',7000),repo.receive(who,local,'fixture',7000)]);
  assert.equal(requests.filter(x=>x.duplicate).length,1);
  assert.equal(requests[0].task.id,requests[1].task.id);
  assert.equal(requests[0].task.approval?.expiresAt,now+7000);
  assert.equal(requests[0].task.approval?.state,'pending');
  assert.equal(requests[0].task.state,'queued');
  await assert.rejects(repo.receive(who,{...local,text:'changed'},'fixture'),/标识已用于不同请求/);
  await assert.rejects(repo.receive({...who,actor:'other'},local,'fixture'),/标识已用于不同请求/);
  await assert.rejects(repo.receive(who,{...local,channel:'slack'},'fixture'),/渠道与接单方式/);
  const external=await repo.receive(who,{...local,channel:'slack'},'fixture',undefined,true);
  assert.ok(!external.duplicate&&!external.task.approval);
  const accepted=await db.query<{count:number}>("SELECT count(*)::integer AS count FROM rundo_task_receipts WHERE kind='accepted'",[]);
  assert.equal(accepted.rows[0].count,2);

  // An injected database failure must roll back both the inbox row and its task.
  await db.exec("ALTER TABLE rundo_task_receipts ADD CONSTRAINT proof_reject CHECK(kind <> 'accepted') NOT VALID;");
  const failing={...local,messageId:'must-rollback'};
  await assert.rejects(repo.receive(who,failing,'fixture'));
  const check=await db.query<{count:number}>("SELECT count(*)::integer AS count FROM rundo_inbox WHERE message_id=$1",[failing.messageId]);
  assert.equal(check.rows[0].count,0);
  await db.exec('ALTER TABLE rundo_task_receipts DROP CONSTRAINT proof_reject;');
  assert.equal((await repo.receive(who,failing,'fixture')).duplicate,false);
  console.log('PostgreSQL 接单证明通过：原消息去重、身份隔离、审批落库及失败全量回滚。');
}finally{await db.close();}
