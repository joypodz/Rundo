import {withLocalPeers} from '../helpers/runtime-proof/runtime-pair.mjs'
import {clock,round,stats} from '../helpers/runtime-proof/base.mjs'
import {writeFile,rename} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'

const n=Number(process.argv[2]??20),holdMs=Number(process.argv[3]??650)
assert.ok(Number.isInteger(n)&&n>0&&n<=1000&&Number.isInteger(holdMs)&&holdMs>0&&holdMs<2000)
const trials=[]
for(let i=0;i<n;i++)trials.push(await withLocalPeers(async({dir,create,approve,events,seen,state,request,faults})=>{
  await writeFile(dir+'/hold','hold')
  const a=await create('A')
  await approve(a)
  await seen('barrier')
  // Only the first session stays blocked. The second task has a different explicit grant.
  await rename(dir+'/hold',dir+'/held')
  const b=await create('B')
  const start=clock()
  await approve(b)
  const approved=clock()
  await delay(holdMs)
  await writeFile(dir+'/release','done')
  const released=await seen('released')
  const prompt=await seen('prompt-B')
  await state(a,'running')
  await state(b,'succeeded')
  await request('/'+a.id+'/cancel',{})
  await state(a,'cancelled')
  const log=await events()
  assert.equal(log.filter(x=>x.what==='prompt-A').length,1)
  assert.equal(log.filter(x=>x.what==='prompt-B').length,1)
  assert.deepEqual(faults,[])
  return {ackMs:round(approved-start),promptMs:round(prompt.at-start),beforeRelease:prompt.at<released.at}
}))
const early=trials.filter(t=>t.beforeRelease).length
console.log(JSON.stringify({scope:'Independent approved B while A waits for session/new. Real loopback, synthetic agents. Times in ms.',
  holdMs,n,early,ack:stats(trials.map(t=>t.ackMs)),prompt:stats(trials.map(t=>t.promptMs)),trials},null,2))
if(process.argv.includes('--strict'))assert.equal(early,n)
