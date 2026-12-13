import {clock,round,stats} from '../helpers/runtime-proof/base.mjs'
import {withLocalPeers} from '../helpers/runtime-proof/runtime-pair.mjs'
import {writeFile} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'

async function trial(variant,holdMs){
  return withLocalPeers(async({dir,create,approve,events,seen,state,request,faults})=>{
    const a=await create('A')
    await approve(a)
    await state(a,'running')
    await seen('prompt-A')
    await writeFile(dir+'/hold','hold')
    const b=await create('B')
    await approve(b)
    await seen('barrier')
    const start=clock()
    const r=await request('/'+a.id+'/cancel',{})
    const ack=clock()
    assert.equal(r.state,'cancel_requested')
    await delay(holdMs)
    await writeFile(dir+'/release','done')
    const released=await seen('released')
    const cancel=await seen('cancel-A')
    await seen('prompt-B')
    await state(a,'cancelled')
    await state(b,'succeeded')
    const end=clock()
    assert.equal((await events()).filter(x=>x.what==='cancel-A').length,1)
    assert.equal((await events()).filter(x=>x.what==='prompt-B').length,1)
    assert.deepEqual(faults,[])
    return {variant,holdMs,httpMs:round(ack-start),peerMs:round(cancel.at-start),bothFinalMs:round(end-start),
      beforeBReleased:cancel.at<released.at,cancelRelativeToBReleaseMs:round(cancel.at-released.at)}
  })
}
const n=Number(process.argv[2]??100),holdMs=Number(process.argv[3]??150)
assert.ok(Number.isInteger(n)&&n>0&&n<=1000&&Number.isInteger(holdMs)&&holdMs>=0&&holdMs<2000)
const trials=[]
for(let i=0;i<n;i++)trials.push(await trial('local',holdMs))
console.log(JSON.stringify({scope:'Real localhost, synthetic ACP, stop A during B session/new. Times in ms.',
  n,holdMs,ack:stats(trials.map(r=>r.httpMs)),peer:stats(trials.map(r=>r.peerMs)),
  bothFinal:stats(trials.map(r=>r.bothFinalMs)),early:trials.filter(r=>r.beforeBReleased).length,trials},null,2))
