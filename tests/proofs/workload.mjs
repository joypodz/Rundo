import {Worker} from 'node:worker_threads'
import {monitorEventLoopDelay} from 'node:perf_hooks'
import {DatabaseSync} from 'node:sqlite'
import {randomBytes} from 'node:crypto'
import {copyFileSync,statSync} from 'node:fs'
import {source,temp,owner,driver,stats,round} from '../helpers/runtime-proof/base.mjs'
import {SqliteRuntimeLedger,seed,dbMeta} from '../helpers/runtime-proof/seed.mjs'
import assert from 'node:assert/strict'
const {createRuntimeApp}=await source('apps/server/src/runtime/app.ts')
const {listenRuntimeLoopback}=await source('apps/server/src/runtime/loopback.ts')
const {memoryStateBus,stateBusWorkerWake}=await source('packages/core/src/index.ts')
const repetitions=Number(process.argv[2]??1),duration=Number(process.argv[3]??50),rate=Number(process.argv[4]??20)
const sizes=(process.argv[5]||'50000').split(',').map(Number)
assert.ok(Number.isInteger(repetitions)&&repetitions>=1&&repetitions<=10)
assert.ok(Number.isInteger(duration)&&duration>=1&&duration<=300&&Number.isInteger(rate)&&rate>=1&&rate<=100)
assert.ok(sizes.length<=6&&sizes.every(n=>Number.isInteger(n)&&n>=0&&n<=250000))
const registered=!process.argv.includes('--unbound')
const modes=[registered?'registered':'unbound']
const selectedEnrollment=registered?{workspace:'demo',configurationRevision:'a'.repeat(64)}:undefined
const profile=process.argv[7]??'stress'
const strict=process.argv.includes('--strict')
assert.ok(['stress','one-tab'].includes(profile))
const journal=process.argv[6]??'default'
assert.ok(['default','wal'].includes(journal))
const rows=[]
function summary(all){
  const ok=all.filter(x=>!x.error)
  const values=op=>ok.filter(x=>x.op===op).map(v=>v.ms)
  const service=op=>ok.filter(x=>x.op===op).map(v=>v.ms-v.lag)
  return {post:stats(values('POST')),get:stats(values('GET')),driverLag:stats(ok.map(v=>v.lag)),
    issuedToParsed:{post:stats(service('POST')),get:stats(service('GET'))},
    over150:values('POST').filter(t=>t>=150).length,errors:all.length-ok.length}
}
async function trial(file,history,kind,rep){
  const db=new DatabaseSync(file)
  if(journal==='wal')db.exec('PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;')
  const wake=stateBusWorkerWake(memoryStateBus()),token=randomBytes(32).toString('hex')
  let bind=0
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:driver,onCommittedWork:wake.publish,localExecutionAvailable:()=>true,
    hooks:{selectedEnrollment,async bind(){bind++;throw Error('no approval')},onText(){}}})
  const ledger=new SqliteRuntimeLedger(db,Date.now,undefined,undefined,undefined,registered?{...owner,...selectedEnrollment,current:()=>true}:undefined)
  const meta=dbMeta(db),faults=[]
  let polls=0
  const listener=await listenRuntimeLoopback({...runtime,pump(){polls++;return runtime.pump()}},0,e=>faults.push(e),wake)
  const histogram=monitorEventLoopDelay({resolution:2})
  // The driver has its own event loop but is in this process. CPU includes
  // server and client. A sampled size is a lower bound on the true peak.
  const wal=()=>statSync(file+'-wal',{throwIfNoEntry:false})?.size??0
  let startCpu=process.cpuUsage(),walPeak=wal()
  const sample=setInterval(()=>{walPeak=Math.max(walPeak,wal())},250)
  histogram.enable()
  try{
    const {rows:raw,peak,elapsed}=await new Promise((resolve,reject)=>{
      const client=new Worker(new URL('../helpers/runtime-proof/load-client.mjs',import.meta.url),{workerData:{url:listener.url,token,rate,duration,profile,strict,seed:20261213+rep}})
      let received
      client.on('message',v=>{if(v==='start'){histogram.reset();polls=0;startCpu=process.cpuUsage();walPeak=wal()}else received=v})
      client.on('error',reject)
      client.on('exit',code=>code===0&&received?resolve(received):reject(Error('client exited '+code)))
    })
    const cpuMicros=process.cpuUsage(startCpu)
    const sampledWalPeakBytes=Math.max(walPeak,wal())
    histogram.disable()
    assert.equal(bind,0)
    assert.deepEqual(faults,[])
    if(profile==='stress')assert.equal(raw.length,(rate+2)*duration)
    else{assert.equal(raw.filter(x=>x.op==='POST').length,rate*duration);assert.ok(raw.some(x=>x.op==='GET'))}
    const eventLoop={p95:round(histogram.percentile(95)/1e6),p99:round(histogram.percentile(99)/1e6),max:round(histogram.max/1e6)}
    const s=summary(raw)
    const count=db.prepare("SELECT COUNT(*) AS n FROM runtime_tasks WHERE state='queued'").get().n
    const missed=raw.filter(r=>r.error&&r.op==='POST')
    for(const r of missed){
      assert.ok(r.id)
      r.committed=!!ledger.webReceipt(owner,r.id,driver)
      delete r.id
    }
    assert.equal(count,12+rate*duration-missed.filter(r=>!r.committed).length)
    console.error(history,kind,rep,'P95:',s.post.p95,'peak:',peak,'errors:',s.errors)
    return {kind,history,rep,meta,count,peak,polls,elapsed:round(elapsed),eventLoop,cpuMicros,sampledWalPeakBytes,...s,
      raw:raw.map(r=>r.error?r:{...r,lag:round(r.lag),ms:round(r.ms)})}
  }finally{clearInterval(sample);histogram.disable();await listener.close();db.close()}
}
for(const history of sizes)await temp(async dir=>{
  const base=dir+'/base.db',db=new DatabaseSync(base)
  new SqliteRuntimeLedger(db)
  seed(db,{history})
  db.close()
  for(let rep=0;rep<repetitions;rep++)for(let j=0;j<modes.length;j++){
    const kind=modes[(j+rep)%modes.length],file=dir+'/'+kind+rep+'.db'
    copyFileSync(base,file)
    rows.push(await trial(file,history,kind,rep))
  }
})
const groups=sizes.flatMap(history=>modes.map(kind=>{
  const rs=rows.filter(r=>r.history===history&&r.kind===kind)
  return {kind,history,...summary(rs.flatMap(r=>r.raw)),loopMax:Math.max(...rs.map(r=>r.eventLoop.max)),
    p95ByRep:rs.map(r=>r.post.p95),peak:Math.max(...rs.map(r=>r.peak))}
}))
console.log(JSON.stringify({scope:'Open-loop localhost, real HTTP authentication and loopback pump, file SQLite. All new work is pending, no real agents. Synthetic Web history. Latency from planned arrival to parsed response, ms.',node:process.version,sqlite:process.versions.sqlite,journal,rate,profile,strict,getRate:profile==='stress'?2:'one GET list, 1200ms after previous response',duration,repetitions,groups,rows},null,2))
