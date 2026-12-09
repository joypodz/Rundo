import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {createRequire} from 'node:module';
import {postgresOutboxMigration,PostgresOutbox,type Queryable} from '../tests/helpers/server/data/postgres-outbox.ts';

// Only this explicitly invoked verification script loads the caller's disposable test dependency.
const dir=process.argv[2];
if(!dir)throw Error('用法：node scripts/postgres-outbox-proof.ts <测试依赖安装目录>');
const {PGlite}=createRequire(resolve(dir,'package.json'))('@electric-sql/pglite') as {
  PGlite:new()=>Queryable&{exec(sql:string):Promise<unknown>;close():Promise<void>};
};
const db=new PGlite();
try{
  await db.exec(postgresOutboxMigration);
  await db.exec(postgresOutboxMigration);
  await db.query(`INSERT INTO rundo_outbox(id,task_id,tenant,actor,channel,installation,thread,task_state,due_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9),($10,$11,$12,$13,$14,$15,$16,$17,$18)`,
    ['a','task-a','one','owner','slack','installation','origin','succeeded',100,
     'b','task-b','one','owner','slack','installation','origin','cancelled',200]);
  const adapter=new PostgresOutbox(db);
  const owner={tenant:'one',channel:'slack',installation:'installation'} as const;
  assert.equal(await adapter.claimDelivery({...owner,tenant:'other'},150,100,2),undefined);
  const first=await adapter.claimDelivery(owner,150,100,2);
  assert.equal(first?.id,'a');
  assert.equal(first?.attempts,1);
  assert.equal(first?.firstAttemptAt,150);
  assert.equal(await adapter.claimDelivery(owner,151,100,2),undefined);
  const newer=await adapter.claimDelivery(owner,260,100,2);
  assert.equal(newer?.id,'a');assert.equal(newer?.attempts,2);assert.notEqual(newer?.token,first?.token);assert.equal(newer?.firstAttemptAt,150);
  assert.equal(await adapter.settleDelivery('a',first!.token,{state:'sent',receipt:'stale'}),false);
  assert.equal(await adapter.settleDelivery('a',newer!.token,{state:'sent',receipt:'ok'}),true);
  const exhausted=await adapter.claimDelivery(owner,260,5,1);
  assert.equal(exhausted?.id,'b');
  assert.equal(await adapter.claimDelivery(owner,266,5,1),undefined);
  const {rows}=await db.query<{state:string}>("SELECT state FROM rundo_outbox WHERE id='b'",[]);
  assert.equal(rows[0]?.state,'review');
  console.log('PostgreSQL SQL 证明通过：租户隔离、领取、过期接管、旧租约拒绝及重试上限。');
}finally{await db.close();}
