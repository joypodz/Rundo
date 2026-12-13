// Closed-loop direct ledger writes, unlike the open-loop SQLite HTTP proof.
// Usage: node tests/proofs/postgres-intake.mjs /absolute/trusted/bin [requests per group]
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {owner,driver,source,stats,round} from '../helpers/runtime-proof/base.mjs'
import {privatePostgres,transactionPort} from '../helpers/runtime-proof/private-postgres.mjs'
const {PostgresRuntimeRepository,postgresRuntimeMigration}=await source('packages/db/src/runtime/postgres.ts')
const requests=Number(process.argv[3]??1000)
assert.ok(Number.isSafeInteger(requests)&&requests>=100&&requests<=10_000)
const report=await privatePostgres(process.argv[2],async({root,connect,info})=>{
  await root.query(postgresRuntimeMigration)
  const host={...owner,workspace:'demo',configurationRevision:'a'.repeat(64),current:()=>true}
  const clients=await Promise.all(Array.from({length:8},()=>connect()))
  const ledgers=clients.map(c=>new PostgresRuntimeRepository(transactionPort(c),Date.now,undefined,host))
  const index=(await root.query("SELECT to_regclass('rundo_runtime_work_index') IS NOT NULL AS has")).rows[0].has
  const rows=[]
  const write=async ledger=>{
    const input={channel:'web',installation:'runtime',thread:'direct',messageId:randomUUID(),text:'核对进展\nsynthetic'}
    const t=performance.now()
    const response=await ledger.receive(owner,input,driver,900000,{workspace:host.workspace,mode:'direct',webBodyLength:input.text.length})
    const ms=performance.now()-t
    assert.equal(response.duplicate,false)
    assert.equal(response.task.approval.state,'pending')
    return ms
  }
  for(const ledger of ledgers)for(let i=0;i<5;i++)await write(ledger)
  for(const concurrency of [1,8]){
    const start=performance.now(),times=[]
    await Promise.all(ledgers.slice(0,concurrency).map(async(ledger,i)=>{
      for(let j=i;j<requests;j+=concurrency)times.push(await write(ledger))
    }))
    const elapsed=performance.now()-start
    assert.equal(times.length,requests)
    rows.push({concurrency,perSecond:round(requests*1000/elapsed),...stats(times),raw:times.map(round)})
  }
  const total=40+requests*2
  for(const table of ['tasks','local_prompts','approvals',...(index?['work_index','web_subjects']:[])]){
    assert.equal((await root.query('SELECT count(*)::int AS count FROM rundo_runtime_'+table)).rows[0].count,total)
  }
  return {info,index,requests,scope:'ms, same owner, closed loop to local PostgreSQL, one durable task per call. No deployed agent or HTTP.',rows}
})
console.log(JSON.stringify(report,null,2))
