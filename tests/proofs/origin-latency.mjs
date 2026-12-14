// Measure the real local path from a synthetic ACP peer's visible answer and
// end_turn to the HTTP fixture. No internet, real account, model or IM token.
import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {http,HttpResponse,passthrough} from 'msw'
import {setupServer} from 'msw/node'
import {mapFixtureOrigins} from '../helpers/msw-loopback.ts'
import {withLocalPeers} from '../helpers/runtime-proof/runtime-pair.mjs'
import {clock,stats,until} from '../helpers/runtime-proof/base.mjs'

const telegram={installation:'fixture',user:'2345',chat:'2345',topic:'0',bot:'fixturebot',
  webhookSecret:'telegram_lab_local_only_not_live',statusToken:'12345678:synthetic_reply_never_live',autoReply:'answer'}
const fixture='http://127.0.0.1:19103'
const order=[4,1,7,3,5,0,6,2]
const strict=process.argv.includes('--strict')
const durations=[],ingress=[]

async function round({dir,origin,token,approve,request,events,seen,faults}){
  const hold=Promise.withResolvers(),received=[]
  const server=setupServer(
    http.all(origin+'/*',()=>passthrough()),
    http.post(fixture+'/bot'+telegram.statusToken+'/sendMessage',async({request})=>{
      const at=clock(),body=await request.json()
      received.push({at,body})
      const reply=body.reply_parameters.message_id
      if(reply===100+order[0])await hold.promise
      return HttpResponse.json({ok:true,result:{message_id:reply+100,chat:{id:2345},reply_to_message:{message_id:reply}}})
    }))
  server.listen({onUnhandledFrame:'error'})
  const restore=mapFixtureOrigins(new Map([[origin,origin],['https://api.telegram.org',fixture]]))
  try{
    const msg=async i=>{
      const body=JSON.stringify({update_id:2000+i,message:{message_id:100+i,chat:{id:2345,type:'private'},
        from:{id:2345,is_bot:false},text:'/rundo Burst-'+i,entities:[{offset:0,length:6,type:'bot_command'}]}})
      const start=clock()
      const res=await fetch(origin+'/v1/runtime/channels/telegram/events',{method:'POST',
        headers:{'x-telegram-bot-api-secret-token':telegram.webhookSecret},body,signal:AbortSignal.timeout(5000)})
      assert.equal(res.status,200)
      assert.equal((await res.json()).ok,true)
      ingress.push(clock()-start)
    }
    const view=async path=>{
      const res=await fetch(origin+'/v1/runtime/tasks'+path,{headers:{authorization:'Bearer rundo-owner-'+token,origin},
        signal:AbortSignal.timeout(5000)})
      assert.equal(res.status,200)
      return res.json()
    }
    for(const i of order)await msg(i)
    await msg(order[0]) // same transport event, no new task or result
    const page=await view('/origins?lane=attention')
    assert.equal(page.items.length,order.length)
    assert.equal((await view('?view=chat')).items.length,0)
    const tasks=await Promise.all(page.items.map(({id})=>request('/'+id)))
    for(const t of tasks)await approve(t)
    await Promise.all(order.map(i=>seen('prompt-Burst-'+i)))
    for(const [n,i] of order.entries()){
      await writeFile(join(dir,'release-'+i),'ok')
      // Keep the very first POST unresolved until all seven later tasks
      // have made it through the same channel. The HTTP timeout is 6s.
      await until(()=>received.length>=n+1,'return '+i,4000)
      assert.deepEqual(received[n].body,{chat_id:2345,text:'回复 '+i,link_preview_options:{is_disabled:true},
        reply_parameters:{message_id:100+i,allow_sending_without_reply:false}})
    }
    hold.resolve()
    await until(async()=>(await view('/origins?lane=history')).items.filter(x=>x.delivered==='answer').length===order.length,'confirmed')
    const wire=await events()
    assert.equal(received.length,8)
    assert.equal(wire.filter(x=>x.what.startsWith('prompt-Burst-')).length,8)
    for(const [index,i] of order.entries()){
      const start=wire.find(x=>x.what==='answer-'+i).at,elapsed=received[index].at-start
      assert.ok(elapsed>=0&&Number.isFinite(elapsed))
      durations.push(elapsed)
    }
    assert.deepEqual(faults,[])
  }finally{hold.resolve();restore();server.close()}
}
for(let i=0;i<3;i++)await withLocalPeers(round,{telegram})
const delivery=stats(durations)
console.log(JSON.stringify({scope:'synthetic ACP answer to intercepted original IM POST, file SQLite, local loopback',
  rounds:3,blockedFirstPerRound:true,duplicatesSuppressed:3,deliveryMs:delivery,callbackAckMs:stats(ingress)}))
if(strict)assert.ok(delivery.p95<250,'a local reply took an extra scheduler interval')
