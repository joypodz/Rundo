// Comparative menu proof. The two backends receive the same scoped
// manifests, point updates and expected menu projections.
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {source,owner,stats,round,temp} from '../helpers/runtime-proof/base.mjs'
import {privatePostgres,transactionPort} from '../helpers/runtime-proof/private-postgres.mjs'
const {sqliteWebExtensions}=await source('packages/db/src/runtime/web-extensions.ts')
const {postgresWebExtensions,postgresExtensionMigration}=await source('packages/db/src/runtime/postgres-extensions.ts')
const registration={workspace:'demo',configurationRevision:'a'.repeat(64)}
const packages=Array.from({length:128},(_,i)=>({
  schemaVersion:1,id:'example.local-'+String(i).padStart(3,'0'),title:'示'.repeat(30),version:'1.0.0',
  page:{description:'页面说明',checklist:['一个','两个','三个']},
  actions:Array.from({length:4},(_,n)=>({id:'draft-'+n,label:'审'.repeat(16),type:'draft',text:'例'.repeat(592)})),
}))
async function exercise(store){
  const read=()=>store.list(owner,'menu')
  let revision=(await read()).revision
  for(const manifest of packages)revision=(await store.apply(owner,{op:'install',revision,manifest})).revision
  const rows=[]
  for(const i of [null,127,0,125]){
    if(i!==null)revision=(await store.apply(owner,{op:'pin',revision,id:packages[i].id,pinned:true})).revision
    const expected=[[],[127],[0,127],[0,125,127]][rows.length]
    const samples=[]
    let bytes
    for(let n=-20;n<300;n++){
      const t=performance.now()
      const body=JSON.stringify(await read())
      if(n>=0)samples.push(round(performance.now()-t))
      const menu=JSON.parse(body)
      bytes=Buffer.byteLength(body)
      assert.equal(menu.revision,revision)
      assert.equal(menu.items.length,3)
      assert.ok(menu.items.every(v=>v.packageId===packages[expected[0]??0].id))
      assert.equal(menu.more,true)
      assert.deepEqual(menu.pages??[],expected.map(index=>({id:packages[index].id,title:packages[index].title})))
      assert.ok(!/页面说明|三个|例|manifest|choices|checked/.test(body)&&bytes<2048)
    }
    rows.push({name:'pinned-'+rows.length,bytes,...stats(samples),raw:samples})
  }
  // Starting after an earlier package must not resurrect pins from that prefix.
  const tail=await store.list(owner,'menu',packages[125].id)
  assert.deepEqual(tail.pages.map(p=>p.id),[packages[127].id])
  assert.deepEqual((await store.list(owner,'menu',packages[127].id)).items,[])
  assert.deepEqual((await store.list({...owner,actor:'separate'},'menu')).items,[])
  return rows
}
const sqlite=await temp(async dir=>{
  const db=new DatabaseSync(dir+'/runtime.db')
  try{return await exercise(sqliteWebExtensions(db,registration))}finally{db.close()}
})
const postgres=await privatePostgres(process.argv[2],async({root,info})=>{
  await root.query(postgresExtensionMigration)
  return {info,rows:await exercise(postgresWebExtensions(transactionPort(root),registration))}
})
console.log(JSON.stringify({scope:'128 large packages × 4 actions, owner ledger to serialized JSON (ms), 20 warmups per cell',
  node:process.version,sqlite:process.versions.sqlite,rows:sqlite,postgres},null,2))
