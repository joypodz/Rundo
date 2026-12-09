import {createProviderBreaker} from '@rundo/core';
import {RemoteStatus} from '@rundo/protocol/execution';
import type {Principal} from '@rundo/protocol';
import type {Driver,DriverCapabilities,StartRequest} from '../index.ts';

type Config=Readonly<{endpoint:string;owner:Principal;credential:()=>string|Promise<string>;
  approve(who:Principal,request:Readonly<StartRequest>):boolean|Promise<boolean>}>;
type Attempt={request:Readonly<StartRequest>;started:Promise<{externalId:string}>;cancel?:Promise<void>};
const invalid=()=>Error('外部 Agent 回执未确认；不会自动重试');
const localId=/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/;
const secret=/^[a-zA-Z0-9._~+\/-]{16,2048}={0,2}$/;
const host=/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){1,12}[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const object=(value:unknown):Record<string,unknown>|undefined=>
  value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined;

async function bounded<T>(callback:()=>T|Promise<T>):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    return await Promise.race([Promise.resolve().then(callback),new Promise<never>((_resolve,reject)=>{
      timer=setTimeout(()=>reject(invalid()),3000);
    })]);
  }finally{clearTimeout(timer);}
}

async function json(response:Response){
  const type=response.headers.get('content-type')?.split(';',1)[0]?.trim().toLowerCase();
  if(!response.ok||type!=='application/json'||!response.body)throw invalid();
  const reader=response.body.getReader();let bytes=0;
  const parts:Uint8Array[]=[];
  try{
    for(let i=0;i<256;i++){
      const state=await reader.read();
      if(state.done)return JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(parts,bytes)));
      if((bytes+=state.value.byteLength)>16_384)throw invalid();
      parts.push(state.value);
    }
    throw invalid();
  }finally{void reader.cancel().catch(()=>{});}
}

/** Explicit HTTPS Rundo wire adapter. Vendor-specific APIs and SSE are separate contracts. */
export class HttpsAgentDriver implements Driver{
  readonly capabilities:DriverCapabilities=Object.freeze({protocolVersion:1,execution:'hosted',recoveryLookup:false,cancellation:true});
  readonly #attempts=new Map<string,Attempt>();
  readonly #handles=new Map<string,Attempt>();
  readonly #breaker=createProviderBreaker();
  readonly #config:Config;
  readonly #endpoint:string;
  constructor(config:Config){
    const url=new URL(config.endpoint);
    if(url.protocol!=='https:'||url.search||url.hash||url.username||url.password||
      !host.test(url.hostname)||!/^\/(?:[a-zA-Z0-9_-]+\/){0,8}$/.test(url.pathname)||
      config.endpoint!==url.href||!config.owner.tenant||!config.owner.actor)throw invalid();
    this.#endpoint=url.href;this.#config=Object.freeze({...config,owner:Object.freeze({...config.owner})});
  }
  get providerAvailability(){return this.#breaker.availability();}
  async #fetch(path:string,method:'GET'|'POST',key?:string,payload?:object){
    let deadline:AbortSignal|undefined;
    try{
      const credential=await bounded(()=>this.#config.credential());
      if(!secret.test(credential)||path==='runs'&&this.providerAvailability.state!=='ready')throw invalid();
      deadline=AbortSignal.timeout(6000);
      // A response may not forward credentials to a new origin, even on same-host redirects.
      const response=await fetch(this.#endpoint+path,{method,redirect:'error',credentials:'omit',cache:'no-store',
        headers:{authorization:'Bearer '+credential,accept:'application/json',
          ...(key&&{'idempotency-key':key}),...(payload&&{'content-type':'application/json'})},
        ...(payload&&{body:JSON.stringify(payload)}),signal:deadline});
      if(response.redirected)throw invalid();
      const {status}=response;
      if(status===401||status===402||status===429){
        this.#breaker.observeFailure(status);
        void response.body?.cancel().catch(()=>{});
        throw invalid();
      }
      return await json(response);
    }catch{
      if(deadline?.aborted)this.#breaker.observeFailure('timeout');
      throw invalid();
    }
  }
  async start(request:StartRequest,principal?:Principal){
    if(!principal||principal.tenant!==this.#config.owner.tenant||principal.actor!==this.#config.owner.actor||
      !localId.test(request.runId)||request.idempotencyKey!==request.runId+':start'||
      typeof request.prompt!=='string'||!request.prompt.trim()||Buffer.byteLength(request.prompt)>12_000)throw invalid();
    const previous=this.#attempts.get(request.runId);
    if(previous){
      if(previous.request.prompt!==request.prompt)throw invalid();
      return previous.started;
    }
    if(this.#attempts.size>=256||this.providerAvailability.state!=='ready')throw invalid();
    const frozen=Object.freeze({...request}),owned=this.#config.owner;
    const result=Promise.withResolvers<{externalId:string}>();
    const entry:Attempt={request:frozen,started:result.promise};
    // Keep even an ambiguous POST receipt: only an explicitly new run can start another execution.
    this.#attempts.set(request.runId,entry);
    void (async()=>{
      if(await bounded(()=>this.#config.approve(owned,frozen))!==true)throw invalid();
      const reply=object(await this.#fetch('runs','POST',frozen.idempotencyKey,{runId:frozen.runId,prompt:frozen.prompt}));
      if(!reply||Object.keys(reply).sort().join(',')!=='externalId,runId'||reply.runId!==frozen.runId||
        typeof reply.externalId!=='string'||!localId.test(reply.externalId)||this.#handles.has(reply.externalId))throw invalid();
      this.#handles.set(reply.externalId,entry);
      return {externalId:reply.externalId};
    })().then(result.resolve,()=>result.reject(invalid()));
    return result.promise;
  }
  async getStatus(externalId:string):Promise<RemoteStatus>{
    const entry=this.#handles.get(externalId);
    if(!entry)throw invalid();
    const reply=object(await this.#fetch('runs/'+externalId,'GET'));
    if(!reply||Object.keys(reply).sort().join(',')!=='externalId,runId,status'||
      reply.runId!==entry.request.runId||reply.externalId!==externalId)throw invalid();
    const status=RemoteStatus.safeParse(reply.status);
    if(!status.success||('summary' in status.data&&Buffer.byteLength(status.data.summary)>12_000))throw invalid();
    return status.data;
  }
  async requestCancel(externalId:string,key:string){
    const entry=this.#handles.get(externalId);
    if(!entry||key!==entry.request.runId+':cancel')throw invalid();
    entry.cancel??=(async()=>{
      const reply=object(await this.#fetch('runs/'+externalId+'/cancel','POST',key,{runId:entry.request.runId}));
      if(!reply||Object.keys(reply).sort().join(',')!=='ack,externalId,runId'||
        reply.runId!==entry.request.runId||reply.externalId!==externalId||reply.ack!==true)throw invalid();
    })();
    return entry.cancel;
  }
}
