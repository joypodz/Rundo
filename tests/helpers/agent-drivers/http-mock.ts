import {MockTransportAck,RemoteStatus} from '../../../packages/protocol/src/preview.ts';
import type {Driver,DriverCapabilities,StartRequest} from '../../../packages/agent-drivers/src/index.ts';
import {readMockEvents} from './mock-sse.ts';

const responseLimit=32*1024;
const safeId=(s:string)=>{
  if(!/^[a-zA-Z0-9:_-]{1,128}$/.test(s))throw new Error('模拟执行标识无效');
  return encodeURIComponent(s);
};
async function readJson(response:Response){
  const stream=response.body?.getReader();
  if(!stream)throw new Error('模拟执行端未返回 JSON');
  let count=0;const chunks:Uint8Array[]=[];
  try{
    for(;;){
      const {done,value}=await stream.read();
      if(done)break;
      count+=value.byteLength;
      if(count>responseLimit)throw new Error('模拟执行端响应过大');
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,count))) as unknown;
  }finally{await stream.cancel().catch(()=>{});}
}

export class HttpMockDriver implements Driver {
  readonly capabilities=Object.freeze({protocolVersion:1,execution:'local',recoveryLookup:true,cancellation:true} satisfies DriverCapabilities);
  private readonly origin:string;
  private readonly credential:string;

  constructor(port:number,credential:string){
    if(!Number.isInteger(port)||port<1||port>65535)throw new Error('模拟执行端口无效');
    if(!/^[0-9a-f]{64}$/.test(credential))throw new Error('模拟执行凭据格式无效');
    // Not a generic HTTP runner: pin the local transport and refuse all redirects.
    this.origin='http://127.0.0.1:'+port;
    this.credential=credential;
  }
  private request(path:string,method:'GET'|'POST',body?:unknown){
    return fetch(this.origin+path,{
      method,body:body===undefined?undefined:JSON.stringify(body),
      headers:{authorization:'Bearer '+this.credential,'content-type':'application/json'},
      signal:AbortSignal.timeout(3000),redirect:'error',
    });
  }
  async start(input:StartRequest){
    safeId(input.runId);safeId(input.idempotencyKey);
    if(input.prompt.length<1||input.prompt.length>12_000)throw new Error('模拟任务文本无效');
    const response=await this.request('/runs','POST',{runId:input.runId,idempotencyKey:input.idempotencyKey,prompt:input.prompt});
    if(response.status!==201&&response.status!==200){await response.body?.cancel();throw new Error('模拟接单结果未确认');}
    return MockTransportAck.parse(await readJson(response));
  }
  async lookup(key:string){
    const response=await this.request('/runs/lookup/'+safeId(key),'GET');
    if(response.status===404){await response.body?.cancel();return undefined;}
    if(!response.ok){await response.body?.cancel();throw new Error('模拟接单状态不可用');}
    return MockTransportAck.parse(await readJson(response));
  }
  async getStatus(externalId:string){
    const response=await this.request('/runs/'+safeId(externalId),'GET');
    if(!response.ok){await response.body?.cancel();throw new Error('模拟执行状态不可用');}
    return RemoteStatus.parse(await readJson(response));
  }
  async *observe(externalId:string,after=0,signal?:AbortSignal){
    const path='/runs/'+safeId(externalId)+'/events';
    if(!Number.isSafeInteger(after)||after<0)throw Error('模拟执行游标无效');
    const deadline=AbortSignal.timeout(5000);
    let response:Response;
    try{
      response=await fetch(this.origin+path,{
        headers:{authorization:'Bearer '+this.credential,Accept:'text/event-stream','Last-Event-ID':String(after)},
        signal:signal?AbortSignal.any([deadline,signal]):deadline,redirect:'error',cache:'no-store',
      });
    }catch{throw Error('模拟执行状态流不可用');}
    // A disconnect only ends observation. The caller can resume the same run from
    // its last committed cursor; this operation never starts or cancels execution.
    yield* readMockEvents(response,externalId,after);
  }
  async requestCancel(externalId:string,idempotencyKey:string){
    safeId(idempotencyKey);
    const response=await this.request('/runs/'+safeId(externalId)+'/cancel','POST',{idempotencyKey});
    await response.body?.cancel();
    // An acknowledgement of intent is never a terminal observation.
    if(response.status!==202&&response.status!==204)throw new Error('模拟取消请求未确认');
  }
}
