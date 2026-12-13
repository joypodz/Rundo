// Query the same logical inbox with 49,920 rows from an unrelated
// installation ahead of it. Only generated fixtures, on disposable stores.
import {DatabaseSync} from 'node:sqlite'
import assert from 'node:assert/strict'
import {owner,driver,source,stats,round,temp} from '../helpers/runtime-proof/base.mjs'
import {SqliteRuntimeLedger,seed,dbMeta} from '../helpers/runtime-proof/seed.mjs'
import {privatePostgres,transactionPort} from '../helpers/runtime-proof/private-postgres.mjs'

const now=1_800_000_000_000,history=50_000
const host={...owner,workspace:'demo',configurationRevision:'a'.repeat(64),current:()=>true}
const active={slack:'active',telegram:'active',feishu:'active'}
async function exercise(ledger,wanted){
  const rows=[]
  for(const [name,sources,expected] of [
    ['web',{},wanted.filter(item=>item.channel==='web')],
    ['one-connected',{slack:'active'},wanted.filter(item=>['web','slack'].includes(item.channel))],
    ['all-connected',active,wanted]
  ]){
    const raw=[]
    assert.ok(expected.length>=64)
    const ids=expected.slice(0,64).map(item=>item.id)
    for(let i=0;i<19;i++){
      const start=performance.now()
      const page=await ledger.inbox(owner,driver,sources)
      if(i>=3)raw.push(performance.now()-start)
      assert.deepEqual(page.map(item=>item.id),ids)
    }
    rows.push({name,...stats(raw),raw:raw.map(round)})
  }
  return rows
}
const sqlite=await temp(async dir=>{
  const db=new DatabaseSync(dir+'/inbox.db')
  try{
    const ledger=new SqliteRuntimeLedger(db,()=>now,undefined,undefined,undefined,host)
    seed(db,{history,now})
    const storage=()=>{
      const meta=dbMeta(db)
      const tables=db.prepare("SELECT sqlite_compileoption_used('ENABLE_DBSTAT_VTAB') AS yes").get().yes?
        db.prepare("SELECT name,sum(pgsize) AS bytes FROM dbstat WHERE name LIKE 'runtime_work_%' GROUP BY name ORDER BY name").all():[]
      return {bytes:meta.page_count*meta.page_size,free:db.prepare('PRAGMA freelist_count').get().freelist_count*meta.page_size,tables}
    }
    const allWeb=storage()
    const wanted=db.prepare('SELECT task_id AS id FROM runtime_approvals ORDER BY expires_at ASC LIMIT 80').all().reverse()
    const patch=db.prepare('UPDATE runtime_tasks SET channel=?,installation=? WHERE id=?')
    db.exec(`BEGIN IMMEDIATE;
      UPDATE runtime_tasks SET channel='slack',installation='previous' WHERE id IN
        (SELECT task_id FROM runtime_approvals ORDER BY expires_at DESC LIMIT 49920)`)
    for(const [i,row] of wanted.entries()){
      row.channel=['slack','telegram','feishu'][i]??'web'
      if(i<3)patch.run(row.channel,'active',row.id)
    }
    db.exec('COMMIT; ANALYZE')
    return {node:process.version,sqlite:process.versions.sqlite,allWeb,mixed:storage(),rows:await exercise(ledger,wanted)}
  }finally{db.close()}
})
const postgres=!process.argv[2]?undefined:await privatePostgres(process.argv[2],async({root,info})=>{
  const {PostgresRuntimeRepository,postgresRuntimeMigration}=await source('packages/db/src/runtime/postgres.ts')
  await root.query(postgresRuntimeMigration)
  const db=transactionPort(root),ledger=new PostgresRuntimeRepository(db,()=>now,undefined,host)
  await db.transaction(async tx=>{
    await tx.query(`INSERT INTO rundo_runtime_tasks(id,tenant,actor,channel,installation,thread,message_id,text,driver_id,state)
      SELECT md5(i::text)::uuid::text,$1,$2,
        CASE WHEN i>=80 THEN 'slack' WHEN i=79 THEN 'telegram' WHEN i=78 THEN 'feishu' ELSE 'web' END,
        CASE WHEN i>80 THEN 'previous' WHEN i>=78 THEN 'active' ELSE 'runtime' END,
        'direct',md5(i::text)::uuid::text,'synthetic',$3,'succeeded'
      FROM generate_series(1,$4::int) AS s(i)`,[owner.tenant,owner.actor,driver,history])
    await tx.query("INSERT INTO rundo_runtime_task_workspaces SELECT id,'demo' FROM rundo_runtime_tasks")
    for(let i=1;i<=history;i+=5000){
      await tx.query(`INSERT INTO rundo_runtime_approvals SELECT md5('a-'||i::text)::uuid::text,md5(i::text)::uuid::text,
        repeat('a',64),$1::bigint+i,'approved' FROM generate_series($2::int,$3::int) AS s(i)`,[now,i,Math.min(history,i+4999)])
    }
  })
  await root.query('ANALYZE')
  const wanted=(await root.query(`SELECT t.id,t.channel FROM rundo_runtime_tasks t JOIN rundo_runtime_approvals a
    ON a.task_id=t.id WHERE t.installation IN ('active','runtime') ORDER BY a.expires_at DESC`)).rows
  assert.equal(wanted.length,80)
  const bytes=(await root.query("SELECT pg_total_relation_size('rundo_runtime_work_index')::float8 AS n")).rows[0].n
  return {info,workIndexBytes:bytes,rows:await exercise(ledger,wanted)}
})
console.log(JSON.stringify({history,scope:'ms, 64 rows, three warmups, 49920 old installation, 77 Web, 3 current IM. Synthetic rows omit outputs.',sqlite,postgres},null,2))
