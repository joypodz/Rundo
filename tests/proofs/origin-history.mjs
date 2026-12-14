// Fresh, synthetic file-backed SQLite. Keep the active set small, then add
// 50,000 inactive IM tasks across four registered sources. No model or network.
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {temp,owner,driver,source,stats} from '../helpers/runtime-proof/base.mjs'
import {SqliteRuntimeLedger} from '../helpers/runtime-proof/seed.mjs'
const {originValues,sqliteOrigins}=await source('packages/db/src/runtime/origins.ts')
const {sqliteStatusDelivery}=await source('packages/db/src/runtime/status-delivery.ts')
const channels=['telegram','dingtalk','slack','feishu']
const scope={owner,driver,workspace:'demo',bindings:Object.fromEntries(channels.map((key,i)=>[key,String(i+1).repeat(64)]))}
const now=1800000000000
await temp(async dir=>{
  const db=new DatabaseSync(dir+'/activity.sqlite')
  try{
    new SqliteRuntimeLedger(db,()=>now)
    sqliteStatusDelivery(db)
    const store=sqliteOrigins(db,scope)
    const t=db.prepare("INSERT INTO runtime_tasks(id,tenant,actor,channel,installation,thread,message_id,text,driver_id,state) VALUES(?,'fixture','owner',?,'fixture',?,?,'synthetic',?,?)")
    const a=db.prepare('INSERT INTO runtime_approvals VALUES(?,?,?,?,?)')
    const n=db.prepare("INSERT INTO runtime_session_nodes VALUES(?,?,NULL,'demo','direct',0)")
    const r=db.prepare('INSERT INTO runtime_origin_routes(task_id,binding,seal,audience,mode,created_at,lane) VALUES(?,?,?,?,?,?,?)')
    function add(i,history=false){
      const id=randomUUID(),approval=randomUUID(),digest='a'.repeat(64),channel=channels[i%4]
      const thread=channel==='dingtalk'?'group:cidFixture==':'room:fixture'
      const event={channel,thread,installation:'fixture',messageId:id}
      const route={binding:scope.bindings[channel],audience:'group',mode:'status'}
      t.run(id,channel,thread,id,driver,history?'succeeded':'queued')
      a.run(approval,id,digest,now+900000,history?'approved':'pending')
      n.run(id,id)
      r.run(...originValues(route,owner,event,driver,'demo',id,approval,digest,now-i),history?2:0)
      return id
    }
    const active=Array.from({length:24},(_,i)=>add(i))
    const measure=async(run,check)=>{
      const times=[]
      for(let i=0;i<28;i++){
        const start=performance.now(),result=await run()
        if(i>=4)times.push(performance.now()-start)
        check(result)
      }
      return stats(times)
    }
    const observe=async()=>({
      counts:await measure(()=>store.summary(),items=>assert.equal(items.reduce((n,x)=>n+x.count,0),24)),
      inbox:await measure(()=>store.page('attention'),page=>assert.deepEqual(page.items.map(x=>x.id),active)),
      idleDelivery:await measure(()=>store.take('dingtalk',now),x=>assert.equal(x,undefined)),
    })
    const empty=await observe()
    db.exec('BEGIN IMMEDIATE')
    const history=Array.from({length:50000},(_,i)=>add(i+100,true))
    const review=history.at(-1)
    db.prepare("INSERT INTO runtime_status_delivery(task_id,state) VALUES(?,'review')").run(review)
    db.exec('COMMIT')
    const before=Number(db.prepare('SELECT total_changes() AS n').get().n)
    const loaded=await observe()
    loaded.history=await measure(()=>store.page('history',undefined,undefined,true),page=>assert.deepEqual(page.items.map(x=>x.id),history.slice(0,40)))
    loaded.withReminders=await measure(()=>store.page('attention',undefined,undefined,true),page=>{
      assert.deepEqual(page.items.map(x=>x.id),[...active,review])
      assert.equal(page.items.at(-1).attention,'delivery')
    })
    loaded.reminderCounts=await measure(()=>store.summary(undefined,true),items=>assert.equal(items.reduce((n,x)=>n+x.count,0),25))
    const {after}=await store.page('history')
    const [created,id]=after.split('.')
    assert.deepEqual((await store.page('history',{created:Number(created),id})).items.map(x=>x.id),history.slice(40,80))
    assert.equal(Number(db.prepare('SELECT total_changes() AS n').get().n),before)
    console.log(JSON.stringify({sources:4,active:24,history:history.length,empty,loaded,unit:'ms',idleWrites:0}))
    if(process.argv.includes('--strict')){
      assert.ok(loaded.counts.p95<15&&loaded.inbox.p95<20&&loaded.idleDelivery.p95<10,'history delayed an active read')
      assert.ok(loaded.history.p95<35,'history paging scanned past its page')
      assert.ok(loaded.reminderCounts.p95<15&&loaded.withReminders.p95<20,'receipt review scanned inactive history')
    }
  }finally{db.close()}
})
