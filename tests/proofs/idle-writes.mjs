// Count SQLite row changes (including trigger writes), not physical disk I/O.
// All tasks are synthetic and each of the 6 open peers has its own run handle.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {withLocalPeers} from '../helpers/runtime-proof/runtime-pair.mjs'
import {stats,round} from '../helpers/runtime-proof/base.mjs'

await withLocalPeers(async({create,approve,events,state,changes,request,faults,origin,token})=>{
  const live=[]
  for(let n=0;n<6;n++){
    const task=await create('held-'+n)
    live.push(task)
    await approve(task)
  }
  await Promise.all(live.map(task=>state(task,'running')))
  await wait(300)
  const start=performance.now(),before=changes()
  await wait(2000)
  const idleChanges=changes()-before,idleMs=round(performance.now()-start)
  const ack=[],done=[]
  for(let i=0;i<12;i++){
    const at=performance.now(),task=await create('B')
    ack.push(performance.now()-at)
    await approve(task)
    await state(task,'succeeded')
    done.push(performance.now()-at)
  }
  const first=live[0],path='/v1/runtime/tasks/'+first.id
  const staged=await fetch(origin+path+'/chat-input',{method:'POST',
    headers:{origin,authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'},
    body:JSON.stringify({requestId:randomUUID(),approvalId:first.approval.id,text:'waiting for a turn boundary'})})
  assert.equal(staged.status,201)
  const {item}=await staged.json()
  await request('/'+first.id+'/followups/'+item.id+'/approval',{digest:item.digest,decision:'approve'})
  const heldAt=performance.now(),baseline=changes()
  await wait(2000)
  const queuedChanges=changes()-baseline,queuedMs=round(performance.now()-heldAt)
  for(const task of live){
    await request('/'+task.id+'/cancel',{})
    await state(task,'cancelled')
  }
  const wire=await events()
  for(let n=0;n<6;n++){
    assert.equal(wire.filter(v=>v.what==='prompt-held-'+n).length,1)
    assert.equal(wire.filter(v=>v.what==='cancel-held-'+n).length,1)
  }
  assert.equal(wire.filter(v=>v.what==='prompt-B').length,12)
  assert.ok(!wire.some(v=>v.what.includes('waiting for a turn boundary')))
  assert.deepEqual(faults,[])
  console.log(JSON.stringify({active:live.length,idleMs,idleChanges,queuedChanges,queuedMs,receiptMs:stats(ack),completionMs:stats(done)}))
  if(process.argv.includes('--strict'))assert.ok(idleChanges<24&&queuedChanges<24)
})
