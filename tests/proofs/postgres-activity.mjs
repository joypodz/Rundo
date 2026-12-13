// Usage: node tests/proofs/postgres-activity.mjs /absolute/trusted/bin
import assert from 'node:assert/strict'
import {owner,driver,source,stats,round} from '../helpers/runtime-proof/base.mjs'
import {privatePostgres,transactionPort} from '../helpers/runtime-proof/private-postgres.mjs'
const {PostgresRuntimeRepository,postgresRuntimeMigration}=await source('packages/db/src/runtime/postgres.ts')
const {postgresActivityPage}=await source('packages/db/src/runtime/postgres-activity.ts')
const history=50_000,now=1_800_000_000_000
const report=await privatePostgres(process.argv[2],async({root,info})=>{
  await root.query(postgresRuntimeMigration)
  const host={...owner,workspace:'demo',configurationRevision:'a'.repeat(64),current:()=>true}
  const db=transactionPort(root)
  const ledger=new PostgresRuntimeRepository(db,()=>now,undefined,host)
  const rows=[]
  const duration=performance.now()
  await db.transaction(async tx=>{
    await tx.query(`INSERT INTO rundo_runtime_tasks(id,tenant,actor,channel,installation,thread,message_id,text,driver_id,state)
      SELECT md5(i::text)::uuid::text,$1,$2,'web','runtime','direct',md5(i::text)::uuid::text,'synthetic',$3,'succeeded'
      FROM generate_series(1,$4::int) AS s(i)`,[owner.tenant,owner.actor,driver,history])
    await tx.query("INSERT INTO rundo_runtime_task_workspaces SELECT id,'demo' FROM rundo_runtime_tasks")
    // Keep the normal statement timeout, including during synthetic setup.
    // All batches commit together. They are excluded from the list latency.
    for(let i=1;i<=history;i+=5000){
      await tx.query(`INSERT INTO rundo_runtime_approvals SELECT md5('a-'||i::text)::uuid::text,md5(i::text)::uuid::text,
        repeat('a',64),$1::bigint+i,'approved' FROM generate_series($2::int,$3::int) AS s(i)`,[now,i,Math.min(history,i+4999)])
    }
  })
  const seedMs=round(performance.now()-duration)
  async function measure(name,fn,length=64){
    const raw=[]
    for(let i=0;i<33;i++){
      const t=performance.now(),items=await fn(),ms=performance.now()-t
      assert.equal(items.length,length)
      if(i>=3)raw.push(ms)
    }
    rows.push({name,...stats(raw),raw:raw.map(round)})
  }
  await root.query('ANALYZE')
  await measure('recent-50000',()=>ledger.inbox(owner,driver))
  const historyPage=cursor=>postgresActivityPage(db,owner,driver,host.workspace,'history',[],cursor)
  await measure('history-50000',async()=>(await historyPage()).items,40)
  const deep=(await root.query(`SELECT task_id AS id,expires_at::float8 AS expires,3 AS lane
    FROM rundo_runtime_approvals ORDER BY expires_at DESC LIMIT 1 OFFSET 49879`)).rows[0]
  await measure('last-120',async()=>(await historyPage(deep)).items,40)
  await root.query(`UPDATE rundo_runtime_task_workspaces SET workspace='another'
    WHERE task_id IN (SELECT task_id FROM rundo_runtime_approvals ORDER BY expires_at DESC LIMIT 49920)`)
  await root.query('ANALYZE')
  await measure('recent-other-first-49920',()=>ledger.inbox(owner,driver))
  await measure('history-other-first-49920',async()=>(await historyPage()).items,40)
  const first=await historyPage(),second=await historyPage(first.next)
  assert.equal(second.next,undefined)
  const all=new Set([...first.items,...second.items].map(item=>item.id))
  assert.equal(all.size,80)
  const membership=await db.query("SELECT task_id FROM rundo_runtime_task_workspaces WHERE workspace='demo'")
  for(const row of membership.rows)assert.ok(all.delete(row.task_id))
  assert.equal(all.size,0)
  const actual=await ledger.inbox(owner,driver)
  const expected=(await root.query(`SELECT a.task_id FROM rundo_runtime_approvals a JOIN rundo_runtime_task_workspaces w
    ON a.task_id=w.task_id WHERE w.workspace='demo' ORDER BY a.expires_at DESC LIMIT 64`)).rows
  assert.deepEqual(actual.map(item=>item.id),expected.map(item=>item.task_id))
  return {info,history,seedMs,scope:'ms, PostgreSQL socket, three warmups per condition, no active peer.',rows}
})
console.log(JSON.stringify(report,null,2))
