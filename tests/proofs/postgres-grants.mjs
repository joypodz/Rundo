// Usage: node tests/proofs/postgres-grants.mjs /absolute/trusted/bin [rounds]
// No external DB connections or credentials. Operates only in a fresh socket-only cluster.
import {randomUUID,createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {owner,driver,source,until,stats} from '../helpers/runtime-proof/base.mjs'
import {privatePostgres,transactionPort} from '../helpers/runtime-proof/private-postgres.mjs'
const {PostgresRuntimeRepository,postgresRuntimeMigration}=await source('packages/db/src/runtime/postgres.ts')
const {postgresReplyReviews}=await source('packages/db/src/runtime/reply-reviews.ts')
const {postgresWebExtensions}=await source('packages/db/src/runtime/postgres-extensions.ts')
const {postgresOperatorControls}=await source('apps/server/src/runtime/operator-controls.ts')
const rounds=Number(process.argv[3]??30)
assert.ok(Number.isInteger(rounds)&&rounds>0&&rounds<=500)
const registration={workspace:'local',configurationRevision:'a'.repeat(64)}
const host={...owner,...registration,current:()=>true}
const event=()=>({channel:'web',installation:'runtime',thread:'direct',messageId:randomUUID(),text:'synthetic'})
const other={...owner,actor:'someone'}
const port=transactionPort
const results=await privatePostgres(process.argv[2],async({root,connect,info,restart})=>{
  let now=1_800_000_000_000
  const clock=()=>now
  const repository=(client,reg=host,hook)=>new PostgresRuntimeRepository(port(client,hook),clock,undefined,reg)
  await root.query(postgresRuntimeMigration)
  await root.query(postgresRuntimeMigration)
  const [left,right]=await Promise.all([connect(),connect()])
  const a=repository(left),b=repository(right)
  const before=repository(root,{...host,configurationRevision:'b'.repeat(64)})
  const writers=[a,b],feedback=[left,right].map(c=>postgresReplyReviews(port(c),host,clock))
  const manifest=JSON.parse(await readFile(new URL('../../examples/web-extensions/weekly-review.json',import.meta.url),'utf8'))
  const stores=[left,right].map(c=>postgresWebExtensions(port(c),host))
  const {revision}=await stores[0].list(owner,'menu')
  const install=await Promise.allSettled(stores.map(s=>s.apply(owner,{op:'install',manifest,revision})))
  assert.equal(install.filter(r=>r.status==='fulfilled').length,1)
  const {revision:ready}=await stores[1].inspect(owner,manifest.id)
  const preferences=await Promise.allSettled(stores.map((s,index)=>s.apply(owner,{
    op:'choose',id:manifest.id,action:'prepare',index,revision:ready})))
  const winners=preferences.map(r=>r.status==='fulfilled')
  assert.equal(winners.filter(Boolean).length,1)
  const saved=await stores[0].inspect(owner,manifest.id)
  assert.equal(saved.choices[0],winners.indexOf(true))
  const inputs=await stores[1].list(owner,'inputs')
  assert.equal(inputs.items.length,1)
  assert.deepEqual(inputs.items[0].actions.map(a=>a.id),['prepare'])
  const input=action=>stores[0].apply(owner,{op:'invoke',placement:'task.input',id:manifest.id,action,revision:inputs.revision})
  assert.equal((await input('prepare')).result.placement,'task.input')
  await assert.rejects(input('pending'))
  await assert.rejects(stores[1].apply(owner,{op:'enabled',id:manifest.id,enabled:false,revision:ready}))
  assert.equal((await stores[0].list(other,'menu')).items.length,0)
  const pinned=await stores[1].apply(owner,{op:'pin',pinned:true,id:manifest.id,revision:saved.revision})
  assert.deepEqual((await stores[0].list(owner,'menu')).pages,[{id:manifest.id,title:manifest.title}])
  const changes=await Promise.allSettled(stores.map((s,i)=>s.apply(owner,{op:'check',id:manifest.id,revision:pinned.revision,
    checked:[true,false,i===0,i===1]})))
  assert.equal(changes.filter(x=>x.status==='fulfilled').length,1)
  const checked=await stores[1].inspect(owner,manifest.id)
  assert.deepEqual(checked.page,{pinned:true,checked:[true,false,...changes.map(x=>x.status==='fulfilled')]})
  await stores[1].apply(owner,{op:'remove',id:manifest.id,revision:checked.revision})
  const empty=await stores[0].list(owner,'menu')
  await assert.rejects(input('prepare'))
  assert.deepEqual(empty.items,[])
  assert.notEqual(empty.revision,revision)
  await stores[0].apply(owner,{op:'install',manifest,revision:empty.revision})
  await assert.rejects(stores[1].apply(owner,{op:'invoke',id:manifest.id,action:'prepare',revision:saved.revision}))
  const approve=async(task,store=a)=>store.decideApproval(owner,task.id,{
    approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'})
  const begin=(task,store=a)=>store.beginForEnrollment(owner,task.id,registration)
  const spend=(task,store=a)=>store.consumeLocalPrompt(owner,task.id,task.approval.id,task.approval.actionDigest,registration)
  const issue=async(input=event())=>{
    const {task}=await a.receive(owner,input,driver,5000)
    await approve(task)
    assert.equal(await begin(task),true)
    return task
  }
  const refused=async(task,expected)=>{
    assert.equal(await spend(task),false)
    assert.equal(await b.refuseLocalPrompt(owner,task.id,task.approval.id,task.approval.actionDigest),true)
    assert.equal((await a.get(owner,task.id))?.state,expected)
  }
  const elapsed=[]
  for(let i=0;i<rounds;i++){
    const input=event()
    const pair=await Promise.all(writers.map(store=>store.receive(owner,input,driver,5000)))
    const task=pair[0].task
    assert.equal(task.id,pair[1].task.id)
    assert.deepEqual(pair.map(r=>r.duplicate).sort(),[false,true])
    await assert.rejects(before.decideApproval(owner,task.id,{
      approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'}))
    await assert.rejects(b.receive(owner,{...input,text:'changed'},driver,5000))
    await approve(task)
    assert.equal(await begin(task,before),false)
    const starts=await Promise.all(writers.map(store=>begin(task,store)))
    assert.deepEqual(starts.sort(),[false,true])
    assert.equal(await spend(task,before),false)
    const at=performance.now()
    const consumed=await Promise.all(writers.map(store=>spend(task,store)))
    elapsed.push(performance.now()-at)
    assert.deepEqual(consumed.sort(),[false,true])
    const external='run-'+i,text='已完成第 '+i+' 次模拟回复。'
    assert.equal(await a.appendOutput(owner,task.id,external,'reply',text),true)
    const finish=()=>b.recordLocalFinal(owner,task.id,external,{state:'succeeded',summary:'synthetic'})
    if(i%2===0)assert.equal(await finish(),true)
    await a.attach(owner,task.id,external)
    if(i%2===1)assert.equal(await finish(),true)
    assert.equal((await b.get(owner,task.id))?.state,'succeeded')
    const view=await feedback[0](owner,task.id)
    assert.equal(view?.revision,0)
    assert.equal(await feedback[1](other,task.id),undefined)
    const textDigest=createHash('sha256').update(text).digest('hex')
    const votes=await Promise.all(feedback.map((review,i)=>review(owner,task.id,{...view,textDigest,
      opinion:i?'accepted':'needs_changes'})))
    assert.equal(votes.filter(Boolean).length,1)
    const confirmed=await feedback[1](owner,task.id)
    assert.equal(confirmed.revision,1)
    assert.equal(confirmed.opinion,votes.find(Boolean).opinion)
    assert.equal(await spend(task),false)
  }
  const lost=await issue()
  const rollback=repository(left,host,value=>{assert.equal(value,true);throw Error('synthetic rollback before commit')})
  await assert.rejects(spend(lost,rollback),/synthetic rollback/)
  assert.equal(await spend(lost,b),true)
  assert.equal(await spend(lost),false)
  const cancelled=await issue()
  await b.flagCancel(owner,cancelled.id)
  await refused(cancelled,'cancelled')

  // Use an actual lock wait, not an arbitrary sleep, to move expiry or pause past the first check.
  const controls=postgresOperatorControls(port(right))
  const waitOnControl=async(task,change,advance)=>{
    await right.query('BEGIN')
    let result
    try{
      await right.query('SELECT 1 FROM rundo_runtime_operator_controls WHERE tenant=$1 AND actor=$2 FOR UPDATE',[owner.tenant,owner.actor])
      if(change)await change()
      result=spend(task)
      await until(async()=>{
        const {rows}=await root.query('SELECT $2::int=ANY(pg_blocking_pids($1::int)) AS blocked',[left.processID,right.processID])
        return rows[0].blocked
      },'waiting for operator controls lock')
      if(advance)now+=5001
      await right.query('COMMIT')
    }catch(e){await right.query('ROLLBACK');await result?.catch(()=>{});throw e}
    assert.equal(await result,false)
    await refused(task,'failed')
  }
  await waitOnControl(await issue(),async()=>{
    const saved=await controls.save(owner,{pauseStarts:true,pausedChannels:[],revision:0})
    assert.equal(saved?.revision,1)
  })
  assert.equal((await controls.save(owner,{pauseStarts:false,pausedChannels:[],revision:1}))?.revision,2)
  await waitOnControl(await issue(),undefined,true)
  const original=event(),pending=await issue(original)
  assert.equal(await spend(pending),true)
  // An acknowledged database commit without a remote acknowledgement must survive restart.
  await restart()
  const db=await connect()
  await db.query(postgresRuntimeMigration)
  const reopened=repository(db)
  const reset=await postgresWebExtensions(port(db),host).inspect(owner,manifest.id)
  assert.deepEqual(reset.page,{pinned:false,checked:[false,false,false,false]})
  assert.deepEqual(reset.choices,[0,0])
  assert.notEqual(reset.revision,ready)
  assert.equal(await spend(pending,reopened),false)
  assert.equal(await begin(pending,reopened),false)
  assert.equal((await reopened.get(owner,pending.id))?.state,'submitting')
  assert.equal(await reopened.webReceipt(owner,original.messageId,driver),pending.id)
  const due=await reopened.nextBatch(driver,16,true,{owner,enrollment:registration})
  assert.equal(due.some(row=>row.id===pending.id&&row.starts===1),false)
  const {rows:[counts]}=await db.query('SELECT count(*)::int AS total,count(*) FILTER(WHERE spent)::int AS spent,count(*) FILTER(WHERE permit)::int AS open FROM rundo_runtime_local_prompts')
  assert.deepEqual(counts,{total:rounds+5,spent:rounds+2,open:0})
  return {info,rounds,independentWriters:2,oneReceipt:rounds,oneClaim:rounds,oneSpend:rounds,
    oneOpinion:rounds,spendPairMs:stats(elapsed),noSend:['prior_cancel','concurrent_pause','expiry_while_waiting'],
    extensionInstallWinners:1,preferenceWinners:1,checklistWinners:1,olderMenuRevoked:true,injectedRollback:true,reopenedAfterCommit:true,counts}
})
console.log(JSON.stringify(results,null,2))
