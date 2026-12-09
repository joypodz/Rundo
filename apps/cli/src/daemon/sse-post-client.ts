import {deviceEventKinds,deviceTunnelCommandKinds} from '@rundo/protocol';
type Scope=Readonly<{nodeId:string;leaseId:string}>;
export type TunnelCommand=Scope&Readonly<{v:1;seq:number;kind:(typeof deviceTunnelCommandKinds)[number];taskId:string}>;
type Progress=Readonly<{seq:number;kind:(typeof deviceEventKinds)[number];taskId:string}>;
const key=(value:unknown):value is string=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(value);
const number=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
const fail=()=>Error('设备隧道未得到可归属的确认');
export class TunnelAuthorizationError extends Error{
  constructor(){super('设备租约不再授权；本机任务状态未改变');}
}
const assertAuthorized=(response:Response)=>{
  if(response.status===401||response.status===403)throw new TunnelAuthorizationError();
};
const bytesLimit=256*1024,maxFrame=8192,maxFrames=128;
const ticket=/^[a-f0-9]{32}$/;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

function command(value:unknown,seq:number,scope:Scope):TunnelCommand{
  if(!value||typeof value!=='object'||Array.isArray(value))throw fail();
  const x=value as Partial<TunnelCommand>;
  if(Object.keys(x).length!==6||x.v!==1||x.seq!==seq||x.nodeId!==scope.nodeId||x.leaseId!==scope.leaseId||
     !key(x.taskId)||(x.kind===undefined||!deviceTunnelCommandKinds.includes(x.kind)))throw fail();
  return {v:1,seq,kind:x.kind,taskId:x.taskId,...scope};
}

/** Trusted HTTPS transport; does not execute received commands or retry unacknowledged POST requests. */
export function tunnelClient(origin:string,scope:Scope,token:string,request:typeof fetch=fetch){
  const host=new URL(origin);
  if(host.protocol!=='https:'||host.origin!==origin||!key(scope.nodeId)||!key(scope.leaseId)||
    typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))throw fail();
  const destination=host.origin;const bound={nodeId:scope.nodeId,leaseId:scope.leaseId};
  const authorization='Bearer '+token;
  async function readinessReply(path:'/challenge'|'',body:object,signal:AbortSignal){
    const reply=await request(destination+'/api/tunnel/readiness'+path,{method:'POST',redirect:'error',cache:'no-store',
      headers:{authorization,'content-type':'application/json'},signal:AbortSignal.any([signal,AbortSignal.timeout(2000)]),body:JSON.stringify(body)});
    const reader=reply.body?.getReader();
    try{
      assertAuthorized(reply);
      if(!reply.ok||!reader)throw fail();
      const decoder=new TextDecoder('utf-8',{fatal:true});let text='',size=0;
      for(;;){
        const {done,value}=await reader.read();if(done)break;
        size+=value.byteLength;if(size>512)throw fail();
        text+=decoder.decode(value,{stream:true});
      }
      const value=JSON.parse(text+decoder.decode()) as Record<string,unknown>;
      if(!value||typeof value!=='object'||Array.isArray(value)||value.v!==1)throw fail();
      return value;
    }finally{void reader?.cancel().catch(()=>{});}
  }
  return {
    async readinessChallenge(signal:AbortSignal){
      const value=await readinessReply('/challenge',{},signal);
      if(Object.keys(value).length!==4||value.nodeId!==bound.nodeId||value.leaseId!==bound.leaseId||
        typeof value.challenge!=='string'||!ticket.test(value.challenge))throw fail();
      return value.challenge;
    },
    async reportReadiness(challenge:string,taskIds:readonly string[],signal:AbortSignal){
      if(!ticket.test(challenge)||!Array.isArray(taskIds)||taskIds.length>32||new Set(taskIds).size!==taskIds.length||!taskIds.every(id=>uuid.test(id)))throw fail();
      const result=await readinessReply('',{v:1,...bound,challenge,taskIds},signal);
      if(Object.keys(result).length!==2||result.accepted!==true)throw fail();
    },
    async *stream(after:number,stop?:AbortSignal){
      if(!number(after))throw fail();
      const attempt=new AbortController();
      const deadline=AbortSignal.timeout(30_000);
      const signal=AbortSignal.any(stop?[stop,attempt.signal,deadline]:[attempt.signal,deadline]);
      const r=await request(destination+'/api/tunnel/stream',{redirect:'error',cache:'no-store',
        headers:{authorization,accept:'text/event-stream','last-event-id':String(after)},signal});
      const body=r.body?.getReader();
      if(!body){attempt.abort();assertAuthorized(r);throw fail();}
      const decoder=new TextDecoder('utf-8',{fatal:true});
      let bytes=0,buffer='',count=0,cursor=after;
      try{
        assertAuthorized(r);
        if(!r.ok||!/^text\/event-stream(?:;|$)/i.test(r.headers.get('content-type')??''))throw fail();
        for(;;){
          const {value,done}=await body.read();
          if(done){if((buffer+decoder.decode()).length!==0)throw fail();return;}
          bytes+=value.byteLength;
          if(bytes>bytesLimit)throw fail();
          buffer+=decoder.decode(value,{stream:true});
          let ending:RegExpExecArray|null;
          while((ending=/\r?\n\r?\n/.exec(buffer))!==null){
            const pos=ending.index;
            if(pos>maxFrame||++count>maxFrames||!Number.isSafeInteger(cursor+1))throw fail();
            const lines=buffer.slice(0,pos).split(/\r?\n/);buffer=buffer.slice(pos+ending[0].length);
            const [idLine,eventLine,dataLine]=lines;
            if(lines.length===1&&idLine?.startsWith(':'))continue;
            if(lines.length!==3||idLine!=='id: '+(cursor+1)||eventLine!=='event: command'||!dataLine?.startsWith('data: '))throw fail();
            const event=command(JSON.parse(dataLine.slice(6)),cursor+1,bound);
            cursor=event.seq;yield event;
          }
          if(buffer.length>maxFrame)throw fail();
        }
      }finally{attempt.abort();void body.cancel().catch(()=>{});}
    },
    async post(events:readonly Progress[],signal?:AbortSignal){
      if(!Array.isArray(events)||events.length<1||events.length>16)throw fail();
      const batch=events.map((event,i)=>{
        if(!event||!number(event.seq)||event.seq===0||(i>0&&event.seq!==events[i-1].seq+1)||!key(event.taskId)||
          !deviceEventKinds.includes(event.kind))throw fail();
        return {seq:event.seq,kind:event.kind,taskId:event.taskId};
      });
      const timer=AbortSignal.timeout(5000);
      const r=await request(destination+'/api/tunnel/events',{method:'POST',redirect:'error',cache:'no-store',
        headers:{authorization,'content-type':'application/json'},signal:signal?AbortSignal.any([signal,timer]):timer,
        body:JSON.stringify({v:1,...bound,events:batch})});
      const read=r.body?.getReader();if(!read){assertAuthorized(r);throw fail();}
      const decoder=new TextDecoder('utf-8',{fatal:true});let body='',received=0;
      try{
        assertAuthorized(r);
        if(!r.ok||!/^application\/json(?:;|$)/i.test(r.headers.get('content-type')??''))throw fail();
        for(;;){const {done,value}=await read.read();if(done)break;
          received+=value.byteLength;if(received>1024)throw fail();body+=decoder.decode(value,{stream:true});
        }
        const ack=JSON.parse(body+decoder.decode());
        if(!ack||typeof ack!=='object'||Object.keys(ack).length!==4||ack.v!==1||ack.nodeId!==bound.nodeId||
          ack.leaseId!==bound.leaseId||ack.acceptedThrough!==batch.at(-1)?.seq)throw fail();
        return {acceptedThrough:ack.acceptedThrough as number};
      }finally{void read.cancel().catch(()=>{});}
    },
  };
}
