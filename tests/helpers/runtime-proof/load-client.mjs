// Independent generator. Time starts on the planned arrival even if the client must queue.
import http from 'node:http'
import {randomUUID} from 'node:crypto'
import {parentPort,workerData} from 'node:worker_threads'
import {setTimeout as delay} from 'node:timers/promises'
const {url,token,rate,duration,profile='stress',seed=1,strict=false}=workerData
const agent=new http.Agent({keepAlive:true,maxSockets:12})
function send(op,id){
  return new Promise((resolve,reject)=>{
    const body=op==='POST'?JSON.stringify({messageId:id??randomUUID(),text:'synthetic'}):null
    const req=http.request(url+'/v1/runtime/tasks',{agent,method:op,headers:{
      authorization:'Bearer rundo-owner-'+token,
      ...(body?{'content-type':'application/json','content-length':Buffer.byteLength(body)}:{})},signal:AbortSignal.timeout(30000)},res=>{
      let content=''
      res.setEncoding('utf8')
      res.on('data',part=>{content+=part})
      res.on('end',()=>{
        try{
          const doc=JSON.parse(content)
          if(body?!(res.statusCode===201&&!doc.duplicate&&doc.task?.approval?.state==='pending'&&doc.task.approval.actionDigest):
            !(res.statusCode===200&&Array.isArray(doc.items)&&doc.items.length<=40))throw Error('invalid HTTP '+res.statusCode)
          resolve()
        }catch(e){reject(e)}
      })
      res.on('error',reject)
    })
    req.on('error',e=>{e.reusedSocket=req.reusedSocket;reject(e)})
    req.end(body)
  })
}
try{
  for(let i=0;i<12;i++)await send('POST')
  await send('GET')
  parentPort.postMessage('start')
  const planned=[]
  let state=seed
  function jitter(){state=(Math.imul(state,1664525)+1013904223)>>>0;return state/2**32}
  for(let i=0;i<rate*duration;i++)planned.push([(i+(profile==='one-tab'?.15+.7*jitter():0))*1000/rate,'POST'])
  if(profile==='stress')for(let i=0;i<2*duration;i++)planned.push([125+i*500,'GET'])
  planned.sort((a,b)=>a[0]-b[0])
  const start=performance.now()+15
  const trials=[]
  let open=0,peak=0
  const refresh=async()=>{
    if(profile!=='one-tab')return
    await delay(140)
    while(performance.now()-start<1000*duration){
      const when=performance.now()
      const op='GET',at=when-start
      const read=send(op).then(()=>({op,at,lag:0,ms:performance.now()-when}),
        e=>({op,at,error:e.code||e.name||'failed'}))
      trials.push(read)
      await read
      if(performance.now()+1200-start>=duration*1000)return
      await delay(1200)
    }
  }
  const background=refresh()
  for(const [at,op] of planned){
    const when=start+at
    const left=when-performance.now()
    if(strict){
      let remaining
      while((remaining=when-performance.now())>0)await delay(Math.ceil(remaining))
    }else if(left>0)await delay(left)
    const launch=performance.now()
    if(strict&&launch<when)throw Error('early generator')
    open++
    peak=Math.max(peak,open)
    const id=op==='POST'?randomUUID():undefined
    trials.push(send(op,id).then(()=>({op,at,lag:Math.max(0,launch-when),ms:performance.now()-when}),
      e=>({op,at,id,error:e.code||e.name||'failed',reusedSocket:e.reusedSocket,failedMs:performance.now()-when})).finally(()=>open--))
  }
  await background
  const rows=await Promise.all(trials)
  parentPort.postMessage({rows,peak,elapsed:performance.now()-start})
}finally{agent.destroy()}
