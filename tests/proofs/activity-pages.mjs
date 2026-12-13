// Synthetic cross-workspace and deep page cost. No offset is sent through
// the product path. OFFSET is used only once to prepare a known test cursor.
import {DatabaseSync} from 'node:sqlite'
import assert from 'node:assert/strict'
import {source,temp,owner,driver,stats,round} from '../helpers/runtime-proof/base.mjs'
import {SqliteRuntimeLedger,seed} from '../helpers/runtime-proof/seed.mjs'
const {SqliteRuntimeFollowups}=await source('packages/db/src/runtime/followups.ts')
const {webActivityPage}=await source('packages/db/src/runtime/work-index.ts')
const history=50_000,now=1_800_000_000_000,rows=[]
function time(name,n,run){
  const samples=[]
  for(let i=0;i<n+3;i++){
    const before=performance.now(),page=run(),ms=performance.now()-before
    assert.equal(page.items.length,40)
    if(i>=3)samples.push(ms)
  }
  rows.push({name,...stats(samples),raw:samples.map(round)})
}
await temp(async dir=>{
  const db=new DatabaseSync(dir+'/web.db')
  try{
    const host={...owner,workspace:'demo',configurationRevision:'a'.repeat(64),current:()=>true}
    const ledger=new SqliteRuntimeLedger(db,()=>now,undefined,undefined,undefined,host)
    new SqliteRuntimeFollowups(db,ledger,()=>now)
    seed(db,{history,now})
    const cursor=db.prepare('SELECT task_id AS id,expires_at AS expires,lane FROM runtime_work_index WHERE lane=3 ORDER BY expires_at DESC,task_id LIMIT 1 OFFSET 49879').get()
    const view=(after,workspace='demo')=>webActivityPage(db,owner,driver,workspace,'history',now,[],after)
    time('first-page',50,()=>view())
    time('last-120',20,()=>view(cursor))
    const end=new Set()
    let after=cursor
    while(after){
      const page=view(after)
      assert.ok(page.items.length>0)
      for(const item of page.items){assert.ok(!end.has(item.id));end.add(item.id)}
      after=page.next
    }
    assert.equal(end.size,120)
    db.exec("UPDATE runtime_session_nodes SET workspace='another' WHERE task_id IN (SELECT task_id FROM runtime_work_index WHERE lane=3 ORDER BY expires_at DESC,task_id LIMIT 49920)")
    const expected=new Set(db.prepare("SELECT task_id FROM runtime_session_nodes WHERE workspace='demo'").all().map(row=>row.task_id))
    assert.equal(expected.size,80)
    for(const item of [...view().items,...view(view().next).items])assert.ok(expected.delete(item.id))
    assert.equal(expected.size,0)
    time('other-workspace-first-49920',12,()=>view())
    time('recent-other-workspace-first-49920',12,()=>({items:ledger.inbox(owner,driver).slice(0,40)}))
    console.log(JSON.stringify({history,node:process.version,sqlite:process.versions.sqlite,scope:'ms, file-backed SQLite, 3 warmups, 40 Web tasks. Deep page and another workspace first.',rows},null,2))
  }finally{db.close()}
})
