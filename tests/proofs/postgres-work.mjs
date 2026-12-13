// Synthetic PG schedule, same cardinalities as work-index.mjs. Uses the
// registered production read path. No driver is bound or launched.
import assert from 'node:assert/strict'
import {owner,driver,source,stats,round} from '../helpers/runtime-proof/base.mjs'
import {privatePostgres,transactionPort} from '../helpers/runtime-proof/private-postgres.mjs'
const {PostgresRuntimeRepository,postgresRuntimeMigration}=await source('packages/db/src/runtime/postgres.ts')
const history=50_000,approved=10_000,now=1_800_000_000_000
const report=await privatePostgres(process.argv[2],async({root,info})=>{
  await root.query(postgresRuntimeMigration)
  const host={...owner,workspace:'demo',configurationRevision:'a'.repeat(64),current:()=>true}
  const execution={owner,localHandles:[],enrollment:host}
  const db=transactionPort(root)
  const ledger=new PostgresRuntimeRepository(db,()=>now,undefined,host)
  const rows=[]
  await db.transaction(async tx=>{
    for(let i=1;i<=history+approved;i+=5000){
      const stop=i+4999
      await tx.query(`INSERT INTO rundo_runtime_tasks(id,tenant,actor,channel,installation,thread,message_id,text,driver_id,state)
        SELECT md5(i::text)::uuid::text,$1,$2,'web','runtime','direct',md5(i::text)::uuid::text,'synthetic',$3,
          CASE WHEN i<=$4 THEN 'succeeded' ELSE 'queued' END FROM generate_series($5::int,$6::int) AS s(i)`,
        [owner.tenant,owner.actor,driver,history,i,stop])
      await tx.query(`INSERT INTO rundo_runtime_task_workspaces SELECT md5(i::text)::uuid::text,'demo'
        FROM generate_series($1::int,$2::int) AS s(i)`,[i,stop])
      if(i>history)await tx.query(`INSERT INTO rundo_runtime_local_prompts(task_id,workspace,revision)
        SELECT md5(i::text)::uuid::text,'demo',$3 FROM generate_series($1::int,$2::int) AS s(i)`,[i,stop,host.configurationRevision])
      await tx.query(`INSERT INTO rundo_runtime_approvals SELECT md5('a-'||i::text)::uuid::text,md5(i::text)::uuid::text,
        repeat('a',64),$1::bigint+i,'approved' FROM generate_series($2::int,$3::int) AS s(i)`,[now-history,i,stop])
    }
  })
  const expected=async offset=>(await root.query(`SELECT md5(i::text)::uuid::text AS id
    FROM generate_series($1::int,$2::int) AS s(i)`,[history+offset+1,history+offset+16])).rows.map(r=>r.id)
  async function measure(name,ids,ready=true){
    const raw=[]
    for(let i=0;i<33;i++){
      const t=performance.now(),list=await ledger.nextBatch(driver,16,ready,execution),ms=performance.now()-t
      assert.deepEqual(list.map(it=>it.id),ids)
      assert.ok(list.every(it=>it.tenant===owner.tenant&&it.actor===owner.actor&&it.starts===Number(ready)&&it.expire===!ready))
      if(i>=3)raw.push(ms)
    }
    rows.push({name,...stats(raw),raw:raw.map(round)})
    console.error(name,'p95 =',stats(raw).p95)
  }
  await root.query('ANALYZE')
  await measure('ready',await expected(0))
  await measure('capacity-full',[],false)
  await root.query(`UPDATE rundo_runtime_local_prompts SET revision=repeat('b',64)
    WHERE task_id IN (SELECT md5(i::text)::uuid::text FROM generate_series($1::int,$2::int) AS s(i))`,[history+1,history+9984])
  await root.query('ANALYZE')
  await measure('superseded-first-9984',await expected(9984))
  await root.query("UPDATE rundo_runtime_local_prompts SET revision=repeat('b',64)")
  await root.query('ANALYZE')
  await measure('none-current',[])
  await root.query('UPDATE rundo_runtime_approvals SET expires_at=expires_at-10000 WHERE expires_at>$1',[now])
  await root.query('ANALYZE')
  await measure('expired',await expected(0),false)
  return {info,history,approved,scope:'ms, real PostgreSQL transaction and clock, 16 candidates, three warmups per condition.',rows}
})
console.log(JSON.stringify(report,null,2))
