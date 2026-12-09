import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {createRequire} from 'node:module';
import {postgresExecutionMigration,PostgresExecutionRepository} from '../tests/helpers/server/data/postgres-execution.ts';
import {PostgresOutbox,type Queryable} from '../tests/helpers/server/data/postgres-outbox.ts';

const dir=process.argv[2];
if(!dir)throw Error('用法：node scripts/postgres-execution-proof.ts <测试依赖安装目录>');
const {PGlite}=createRequire(resolve(dir,'package.json'))('@electric-sql/pglite') as {
  PGlite:new()=>Queryable&{exec(sql:string):Promise<unknown>;close():Promise<void>};
};
const db=new PGlite();
const owner={tenant:'one',actor:'owner'};
const t0=1_800_000_000_000;
let now=t0;
try{
  await db.exec(postgresExecutionMigration);
  await db.exec(postgresExecutionMigration);
  const adapter=new PostgresExecutionRepository(db,()=>now);
  for(const id of ['run','expiring','withdrawn','late','rejected']){
    await db.query(`INSERT INTO rundo_tasks(id,tenant,actor,channel,installation,thread,text,driver_id,external_source)
      VALUES($1,$2,$3,'slack','fixture','original','private task','mock',true)`,[id,owner.tenant,owner.actor]);
  }
  for(const [id,deadline] of [['run',t0+2000],['expiring',t0],['withdrawn',t0+2000],['late',t0],['rejected',t0+2000]] as const){
    await db.query("INSERT INTO rundo_approvals VALUES ($1,$2,$3,$4,'pending')",[id+'-gate',id,'digest',deadline]);
  }
  assert.equal(await adapter.get({...owner,tenant:'other'},'run'),undefined);
  assert.equal(await adapter.begin(owner,'run'),false);
  assert.deepEqual((await adapter.runnable('')).map(task=>task.id),['expiring','late']);
  assert.equal(await adapter.expireApproval(owner,'run'),false);
  assert.equal(await adapter.expireApproval(owner,'expiring'),true);
  assert.equal((await adapter.get(owner,'expiring'))?.approval?.state,'expired');
  assert.equal((await adapter.flagCancel(owner,'withdrawn'))?.approval?.state,'withdrawn');
  const allow={approvalId:'run-gate',actionDigest:'digest',decision:'approve'} as const;
  assert.equal(await adapter.decideApproval({...owner,actor:'stranger'},'run',allow),undefined);
  await assert.rejects(adapter.decideApproval(owner,'run',{...allow,actionDigest:'wrong'}),/审批不匹配/);
  await assert.rejects(adapter.decideApproval(owner,'late',{...allow,approvalId:'late-gate'}),/审批已过期/);
  assert.equal((await adapter.get(owner,'late'))?.state,'cancelled');
  const declined=await adapter.decideApproval(owner,'rejected',{...allow,approvalId:'rejected-gate',decision:'reject'});
  assert.equal(declined?.approval?.state,'rejected');
  assert.equal(declined?.state,'cancelled');
  assert.equal((await adapter.decideApproval(owner,'run',allow))?.approval?.state,'approved');
  assert.equal((await adapter.decideApproval(owner,'run',allow))?.approval?.state,'approved');
  await assert.rejects(adapter.decideApproval(owner,'run',{...allow,decision:'reject'}),/审批已关闭/);
  const attempts=await Promise.all([adapter.begin(owner,'run'),adapter.begin(owner,'run')]);
  assert.equal(attempts.filter(Boolean).length,1);
  await adapter.deferRecovery(owner,'run');now=t0+2000;await adapter.deferRecovery(owner,'run');
  assert.ok(!(await adapter.runnable('')).some(task=>task.id==='run'));
  assert.equal(Number((await db.query<{next_at:number}>("SELECT next_at FROM rundo_recovery_delays WHERE task_id='run'",[])).rows[0]?.next_at),t0+4000);
  assert.equal((await adapter.flagCancel(owner,'run'))?.state,'submitting');
  await adapter.attach(owner,'run','original-id');
  assert.equal((await adapter.get(owner,'run'))?.state,'cancel_requested');
  await adapter.finish(owner,'run','different-id',{state:'cancelled'});
  assert.equal((await adapter.get(owner,'run'))?.state,'cancel_requested');
  await adapter.finish(owner,'run','original-id',{state:'cancelled'});
  await adapter.finish(owner,'run','original-id',{state:'cancelled'});
  const {rows}=await db.query<{id:string}>("SELECT id FROM rundo_task_receipts WHERE task_id='run'",[]);
  assert.deepEqual(rows,[{id:'run:terminal'}]);
  const outbox=new PostgresOutbox(db);
  const claim=await outbox.claimDelivery({tenant:owner.tenant,channel:'slack',installation:'fixture'},now,1000,5);
  assert.equal(claim?.thread,'original');
  assert.equal(claim?.taskState,'cancelled');
  console.log('PostgreSQL 执行 SQL 证明通过：审批闸门、单次领取、取消对账及同事务回执。');
}finally{await db.close();}
