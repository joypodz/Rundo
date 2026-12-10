import type {Readable} from 'node:stream';
import {z} from 'zod';
import {RemoteStatus} from '@rundo/protocol/execution';

export const brokerError=()=>Error('扩展加载或注册失败');
export const maxBytes=96*1024,maxPending=8;
const uuid=z.uuid(),id=z.string().min(1).max(128).refine(s=>s===s.trim());
const principal=z.strictObject({tenant:z.string().min(1).max(64),actor:z.string().min(1).max(64)});
const taskKey=(kind:'start'|'cancel')=>z.string().refine(s=>s.endsWith(':'+kind)&&uuid.safeParse(s.slice(0,-kind.length-1)).success);
const run=z.strictObject({runId:uuid,idempotencyKey:taskKey('start'),prompt:z.string().min(1).max(12_000)
  .refine(s=>Buffer.byteLength(s)<=12_000)}).refine(v=>v.idempotencyKey===v.runId+':start');
export const capabilities=z.strictObject({protocolVersion:z.literal(1),execution:z.literal('hosted'),recoveryLookup:z.boolean(),cancellation:z.boolean()});
export const operation=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('init'),directory:z.string().min(1).max(4096),driver:z.string().regex(/^[a-z][a-z0-9-]{0,47}:[a-z][a-z0-9-]{0,47}$/),
    sha256:z.string().regex(/^[a-f0-9]{64}$/)}),
  z.strictObject({op:z.literal('start'),request:run,principal}),
  z.strictObject({op:z.literal('lookup'),key:taskKey('start')}),
  z.strictObject({op:z.literal('status'),externalId:id}),
  z.strictObject({op:z.literal('cancel'),externalId:id,key:taskKey('cancel')}),
]);
export type Operation=z.infer<typeof operation>;
const header={v:z.literal(1),nonce:uuid,seq:z.number().int().positive().safe()};
export const request=z.strictObject({...header,operation});
export const reply=z.discriminatedUnion('ok',[
  z.strictObject({...header,ok:z.literal(false)}),
  z.strictObject({...header,ok:z.literal(true),value:z.unknown()}),
]);
export const external=z.strictObject({externalId:id});
export function result(op:Operation['op'],value:unknown){
  switch(op){
    case 'init':return capabilities.parse(value);
    case 'start':return external.parse(value);
    case 'lookup':return external.nullable().parse(value);
    case 'status':return RemoteStatus.parse(value);
    case 'cancel':return z.null().parse(value);
  }
}

export function encode(value:unknown){
  const body=JSON.stringify(value)+'\n';if(Buffer.byteLength(body)>maxBytes)throw brokerError();return body;
}

/** A private pipe, not stdout. Bound bytes before JSON parsing, including split UTF-8. */
export function frames(stream:Readable,receive:(value:unknown)=>void,closed:()=>void){
  let chunks:Buffer[]=[],length=0,ended=false;
  const fail=()=>{if(ended)return;ended=true;chunks=[];closed();};
  stream.on('error',fail);stream.once('end',fail);
  stream.on('data',(chunk:Buffer)=>{
    if(ended)return;
    try{
      let start=0;
      while(start<chunk.length){
        const lf=chunk.indexOf(10,start),end=lf===-1?chunk.length:lf;
        length+=end-start;if(length>=maxBytes)throw brokerError();
        if(end>start)chunks.push(chunk.subarray(start,end));
        if(lf===-1)return;
        const line=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,length));
        chunks=[];length=0;receive(JSON.parse(line));start=lf+1;
      }
    }catch{fail();}
  });
}
