// From the candidate root, pass an absolute path to a trusted, installed
// reference checkout. No real user database is accepted or opened.
import {DatabaseSync} from 'node:sqlite'
import {copyFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {join,isAbsolute} from 'node:path'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
import {temp,owner,driver,stats,round} from '../helpers/runtime-proof/base.mjs'
import {SqliteRuntimeLedger,seed,dbMeta} from '../helpers/runtime-proof/seed.mjs'
const root=process.argv[2]
assert.ok(root&&isAbsolute(root),'Provide the absolute root of an installed reference checkout')
const {SqliteRuntimeLedger:Earlier}=await import(pathToFileURL(join(root,'packages/db/src/runtime/ledger.ts')).href)
const history=50_000,now=1_800_000_000_000
function authority(db){
  const digest=createHash('sha256')
  for(const [table,sort] of [['tasks','id'],['approvals','task_id'],['session_nodes','task_id']]){
    for(const row of db.prepare('SELECT * FROM runtime_'+table+' ORDER BY '+sort).iterate())
      digest.update(JSON.stringify(row)).update('\n')
  }
  return digest.digest('hex')
}
function space(db){
  const {page_count,page_size}=dbMeta(db)
  return {total:page_count*page_size,unused:db.prepare('PRAGMA freelist_count').get().freelist_count*page_size}
}
const report=await temp(async dir=>{
  const base=join(dir,'origin.db'),before=new DatabaseSync(base)
  let original,storage,version
  try{
    new Earlier(before,()=>now)
    seed(before,{history,pending:80,now})
    before.exec(`UPDATE runtime_tasks SET channel='slack',installation='previous' WHERE id IN
      (SELECT task_id FROM runtime_approvals ORDER BY expires_at DESC LIMIT 16)`)
    original=authority(before)
    version=before.prepare("SELECT 1 FROM sqlite_schema WHERE name='runtime_index_versions'").get()?
      before.prepare('SELECT name FROM runtime_index_versions ORDER BY name').all().map(row=>row.name):[]
    storage=space(before)
  }finally{before.close()}
  const migrated=[],reopened=[]
  let updated
  for(let i=0;i<3;i++){
    const target=join(dir,i+'.db')
    copyFileSync(base,target)
    for(const values of [migrated,reopened]){
      const db=new DatabaseSync(target)
      try{
        const start=performance.now()
        const ledger=new SqliteRuntimeLedger(db,()=>now)
        values.push(round(performance.now()-start))
        assert.equal(db.prepare('SELECT count(*) AS n FROM runtime_work_index').get().n,history+80)
        assert.equal(ledger.inbox(owner,driver).filter(t=>t.channel==='web'&&t.approvalState==='pending').length,64)
        assert.equal(ledger.inbox(owner,driver,{slack:'previous'}).filter(t=>t.channel==='slack').length,16)
        assert.equal(ledger.inbox(owner,driver,{slack:'current'}).filter(t=>t.channel==='slack').length,0)
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
        assert.equal(authority(db),original)
        updated=space(db)
      }finally{db.close()}
    }
  }
  return {scope:'ms to construct ledger on fresh copy and reopen it, 50000 completed and 80 pending. Authority rows hashed before/after.',
    node:process.version,sqlite:process.versions.sqlite,version,storage,updated,matched:true,migrated:{...stats(migrated),raw:migrated},reopened:{...stats(reopened),raw:reopened}}
})
console.log(JSON.stringify(report,null,2))
