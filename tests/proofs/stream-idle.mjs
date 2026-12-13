// Four independent stream cursors. The producer may be local (hint), or
// another process with no shared notification. Only committed SQLite rows count.
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {source,owner,driver,round} from '../helpers/runtime-proof/base.mjs'
const {SqliteRuntimeLedger}=await source('packages/db/src/runtime/ledger.ts')
const {streamRuntimeOutput,createOutputHints}=await source('apps/server/src/session/output-stream.ts')
const db=new DatabaseSync(':memory:'),readers=[]
try{
  const ledger=new SqliteRuntimeLedger(db)
  const {task:{id,approval}}=ledger.receive(owner,{channel:'web',installation:'runtime',thread:'direct',
    messageId:randomUUID(),text:'synthetic'},driver)
  ledger.decideApproval(owner,id,{approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'})
  ledger.begin(owner,id)
  ledger.attach(owner,id,'bound')
  const hints=createOutputHints?.(),controller=new AbortController()
  const frames=[0,0,0,0]
  let closed=0
  for(let i=0;i<4;i++){
    const stream=streamRuntimeOutput(0,controller.signal,async cursor=>{
      frames[i]++
      const task=ledger.get(owner,id)
      assert.equal(task.id,id)
      return {state:task.state,chunks:ledger.readOutput(owner,id,cursor)}
    },()=>closed++,hints?.forTask(id))
    readers.push(stream.getReader())
  }
  const read=()=>Promise.all(readers.map(reader=>reader.read()))
  const first=read(),start=performance.now()
  const other=randomUUID()
  for(let j=0;j<20;j++){
    for(let i=0;i<1000;i++)hints?.publish(other)
    await wait(100)
  }
  const idle={elapsed:round(performance.now()-start),readPasses:[...frames],unrelatedHints:hints?20000:0}
  const send=(n,notify)=>{
    const started=performance.now()
    assert.equal(ledger.appendOutput(owner,id,'bound','m','output-'+n),true)
    if(notify)for(let i=0;i<500;i++)hints?.publish(id)
    return started
  }
  const measure=async(n,pending,started)=>{
    const results=await pending
    for(const packet of results)assert.match(new TextDecoder().decode(packet.value),new RegExp('^id: '+n+'\\nevent: output\\ndata: .*output-'+n))
    return round(performance.now()-started)
  }
  const local=await measure(1,first,send(1,true))
  const pending=read()
  await wait(1150)
  const lost=await measure(2,pending,send(2,false))
  const ended=read()
  ledger.finish(owner,id,'bound',{state:'succeeded',summary:'synthetic'})
  hints?.publish(id)
  assert.ok((await ended).every(packet=>packet.done))
  assert.equal(closed,4)
  if(hints){
    assert.ok(idle.readPasses.every(n=>n<16))
    assert.ok(frames.every(n=>n<32))
    assert.ok(local<250&&lost<1000)
  }
  console.log(JSON.stringify({scope:'ms, memory SQLite; 4 consumers; one pass = task and output lookup per stream',
    idle,local,lost,closed,readPassesTotal:frames},null,2))
}finally{await Promise.all(readers.map(r=>r.cancel().catch(()=>{})));db.close()}
