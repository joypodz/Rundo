import {createHash} from 'node:crypto'
import {source} from './base.mjs'
export const {SqliteRuntimeLedger}=await source('packages/db/src/runtime/ledger.ts')
function uuid(n){
  const s=createHash('sha256').update('fixture/'+n).digest('hex')
  return [s.slice(0,8),s.slice(8,12),'4'+s.slice(13,16),'8'+s.slice(17,20),s.slice(20,32)].join('-')
}
export function seed(db,{history=0,pending=0,ready=0,expired=0,now=Date.now()}){
  const t=db.prepare(`INSERT INTO runtime_tasks(id,tenant,actor,channel,installation,thread,message_id,text,driver_id,state)
    VALUES(?,'fixture','owner','web','runtime','direct',?,'synthetic','local-acp',?)`)
  const a=db.prepare('INSERT INTO runtime_approvals VALUES(?,?,?,?,?)')
  const s=db.prepare("INSERT INTO runtime_session_nodes VALUES(?,?,NULL,'demo','direct',0)")
  const hash='e'.repeat(64)
  const batch=(prefix,n,state,approval,offset)=>{
    for(let i=0;i<n;i++){
      const id=uuid(prefix+i)
      t.run(id,id,state)
      a.run(uuid('a'+prefix+i),id,hash,now+offset+i,approval)
      s.run(id,id)
    }
  }
  db.exec('BEGIN IMMEDIATE')
  batch('terminal',history,'succeeded','approved',-10_000_000)
  batch('pending',pending,'queued','pending',5_000_000)
  batch('ready',ready,'queued','approved',5_000_000)
  batch('expired',expired,'queued','pending',-1_000_000)
  db.exec('COMMIT')
}
export const dbMeta=db=>Object.fromEntries(['journal_mode','synchronous','page_size','page_count','cache_size'].map(k=>[k,db.prepare('PRAGMA '+k).get()[k]]))
