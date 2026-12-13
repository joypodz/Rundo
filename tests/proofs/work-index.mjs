// File-backed, single-process synthetic timings. Never points at an existing user's database.
import {DatabaseSync} from 'node:sqlite'
import assert from 'node:assert/strict'
import {source,temp,owner,driver,stats,round} from '../helpers/runtime-proof/base.mjs'
import {SqliteRuntimeLedger,seed,dbMeta} from '../helpers/runtime-proof/seed.mjs'
const {sqliteWebExtensions}=await source('packages/db/src/runtime/web-extensions.ts')
const count=10_000, now=1_800_000_000_000
const host={...owner,workspace:'demo',configurationRevision:'a'.repeat(64),current:()=>true}
const results=[]
function measure(name,n,fn,ok){
  const samples=[]
  for(let i=0;i<n+4;i++){
    const t=performance.now(),value=fn(),ms=performance.now()-t
    ok(value)
    if(i>=4)samples.push(ms)
  }
  results.push({name,...stats(samples),raw:samples.map(round)})
}
await temp(async dir=>{
  const db=new DatabaseSync(dir+'/runtime.db')
  try{
    const ledger=new SqliteRuntimeLedger(db,()=>now,undefined,undefined,undefined,host)
    seed(db,{ready:count,history:50_000,now})
    const pin=db.prepare(`INSERT INTO runtime_local_prompts(task_id,workspace,revision)
      SELECT task_id,'demo',? FROM runtime_work_index WHERE lane=2`)
    pin.run(host.configurationRevision)
    const due=()=>ledger.due(driver,16,true,host)
    const ready=items=>{assert.equal(items.length,16);assert.ok(items.every(j=>j.starts===1))}
    measure('ready',200,due,ready)
    db.exec(`UPDATE runtime_local_prompts SET revision='${'b'.repeat(64)}' WHERE task_id IN (
      SELECT task_id FROM runtime_work_index WHERE lane=2 ORDER BY expires_at,task_id LIMIT 9984)`)
    measure('superseded-first-9984',30,due,ready)
    db.exec(`UPDATE runtime_local_prompts SET revision='${'b'.repeat(64)}'`)
    measure('none-current',30,due,items=>assert.deepEqual(items,[]))
    db.exec(`UPDATE runtime_approvals SET expires_at=0 WHERE task_id IN (
      SELECT task_id FROM runtime_work_index WHERE lane=2)`)
    measure('expired',60,()=>ledger.due(driver,16,false,host),items=>{
      assert.equal(items.length,16);assert.ok(items.every(j=>!j.starts))
    })
    const store=sqliteWebExtensions(db,host)
    let revision=store.list(owner,'menu').revision
    for(let i=0;i<128;i++){
      const manifest={schemaVersion:1,version:'1.0.0',id:'synthetic.review-'+i,title:'示'.repeat(30),
        ...(i>=125?{page:{description:'页面',checklist:['一个']}}:{}),
        actions:[0,1,2,3].map(n=>({id:'task-'+n,label:'审'.repeat(16),type:'draft',text:'例'.repeat(592)}))}
      revision=store.apply(owner,{op:'install',revision,manifest}).revision
    }
    const menu=()=>JSON.stringify(store.list(owner,'menu'))
    const bytes=Buffer.byteLength(menu())
    measure('menu-128',300,menu,body=>{
      const value=JSON.parse(body)
      assert.equal(value.items.length,3);assert.equal(value.revision,revision)
      assert.equal(value.more,true);assert.ok(!body.includes('例'));assert.ok(bytes<2048)
    })
    const pins=[125,126,127].map(i=>'synthetic.review-'+i)
    for(const id of pins)revision=store.apply(owner,{op:'pin',revision,id,pinned:true}).revision
    const pinnedBytes=Buffer.byteLength(menu())
    measure('menu-128-pinned',300,menu,body=>{
      const value=JSON.parse(body)
      assert.equal(value.items.length,3);assert.equal(value.revision,revision)
      assert.deepEqual(value.pages.map(p=>p.id),pins)
      assert.equal(value.more,true);assert.ok(!body.includes('例'));assert.ok(!body.includes('页面'));assert.ok(pinnedBytes<2048)
    })
    console.log(JSON.stringify({scope:'File SQLite, 50k historical, 10k approved, 16 candidates, 128 packages with 4 actions, no prompts launched. Durations in ms, four warmups per cell.',node:process.version,sqlite:process.versions.sqlite,count,bytes,pinnedBytes,meta:dbMeta(db),results},null,2))
  }finally{db.close()}
})
