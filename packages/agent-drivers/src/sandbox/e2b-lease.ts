import {randomUUID} from 'node:crypto';
import type {SandboxCreateFence,SandboxScope} from '@rundo/protocol/sandbox';

const endpoint='https://api.e2b.app';
const scopePart=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const externalId=/^[a-zA-Z0-9][a-zA-Z0-9-]{0,127}$/;
const templateId=/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/;
const limit=16_384;
const maxAge=180_000;
const denied=()=>Error('云沙盒操作未确认');
const discard=(response:Response)=>{void response.body?.cancel().catch(()=>{});};
type Row={scope:string;expiresAt:number;providerId?:string;state:'active'|'paused'|'unconfirmed'|'destroyed';busy:boolean;
  cleanup?:ReturnType<typeof setTimeout>};
type Config=Readonly<{apiKey:string;template:string;createFence:SandboxCreateFence;authorize(scope:SandboxScope,operation:'create'|'pause'|'resume'):boolean;clock?:()=>number}>;
const key=(scope:SandboxScope)=>{
  if(!scope||![scope.tenant,scope.actor,scope.leaseId].every(x=>typeof x==='string'&&scopePart.test(x)))throw denied();
  return JSON.stringify([scope.tenant,scope.actor,scope.leaseId]);
};
async function readId(response:Response){
  if(!response.body||!response.headers.get('content-type')?.startsWith('application/json'))throw denied();
  const reader=response.body.getReader();const blocks:Uint8Array[]=[];let size=0;
  try{
    for(let i=0;i<64;i++){
      const part=await reader.read();
      if(part.done){
        const value:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(blocks,size)));
        if(!value||typeof value!=='object'||!('sandboxID' in value)||typeof value.sandboxID!=='string'||!externalId.test(value.sandboxID))
          throw denied();
        return value.sandboxID;
      }
      size+=part.value.byteLength;
      if(size>limit)throw denied();
      blocks.push(part.value);
    }
    throw denied();
  }finally{await reader.cancel().catch(()=>{});}
}

/** Opt-in E2B control-plane adapter. No command, guest files, credentials or preview URL are exposed. */
export function makeE2bLeaseClient(config:Config){
  const {apiKey,template,createFence,authorize,clock=Date.now}=config;
  if(!/^[A-Za-z0-9_-]{16,256}$/.test(apiKey)||!templateId.test(template)||typeof authorize!=='function'||typeof createFence?.reserve!=='function')throw denied();
  const rows=new Map<string,Row>(),byScope=new Set<string>();
  let watermark=0;
  const now=()=>{
    const seen=clock();
    if(!Number.isSafeInteger(seen)||seen<0||seen>Number.MAX_SAFE_INTEGER-maxAge)throw denied();
    return watermark=Math.max(seen,watermark);
  };
  const request=async(method:'POST'|'DELETE',path:string,body?:object,idempotency?:string)=>{
    const response=await fetch(endpoint+path,{method,redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(4000),
      headers:{'X-API-Key':apiKey,...(body?{'Content-Type':'application/json'}:{}),...(idempotency?{'Idempotency-Key':idempotency}:{})},
      ...(body?{body:JSON.stringify(body)}:{})});
    if(response.redirected)throw denied();
    return response;
  };
  const state=(id:string,row:Row)=>Object.freeze({id,state:row.state,expiresAt:row.expiresAt});
  const at=(scope:SandboxScope,id:string)=>{
    const row=rows.get(id);
    if(!row||row.scope!==key(scope)||row.busy||!row.providerId||row.state==='destroyed')throw denied();
    return row;
  };
  const forget=(id:string,row:Row)=>{clearTimeout(row.cleanup);byScope.delete(row.scope);rows.delete(id);};
  const remove=async(id:string,row:Row)=>{
    if(row.busy||!row.providerId)throw denied();
    row.busy=true;row.state='unconfirmed';
    try{
      const response=await request('DELETE','/sandboxes/'+row.providerId);
      if(![204,404].includes(response.status)){discard(response);throw denied();}
      discard(response);row.state='destroyed';forget(id,row);
    }catch{throw denied();}finally{row.busy=false;}
  };
  const releaseAtExpiry=(id:string,row:Row)=>{
    clearTimeout(row.cleanup);
    row.cleanup=setTimeout(()=>{if(row.providerId)void remove(id,row).catch(()=>{});
      // Unknown create outcomes have no remote ID. Keep their scope fenced; do not retry production creation.
    },Math.max(1,row.expiresAt-now()));row.cleanup.unref();
  };
  return Object.freeze({
    async create(scope:SandboxScope,ttlMs:number){
      const owner=key(scope);
      if(!Number.isSafeInteger(ttlMs)||ttlMs<1000||ttlMs>maxAge||rows.size>=64||byScope.has(owner)||!authorize(scope,'create'))throw denied();
      const id=randomUUID(),createdAt=now(),expiresAt=createdAt+ttlMs;
      // If the host dies even before receiving a sandbox ID, the same submitted lease
      // must never get a new key or deadline. A reserved but unsent intent stays fenced.
      try{
        if(createFence.reserve({scope,key:id,createdAt,expiresAt})!==true)throw denied();
      }catch{throw denied();}
      const row:Row={scope:owner,expiresAt,state:'unconfirmed',busy:true};
      rows.set(id,row);byScope.add(owner);
      try{
        const response=await request('POST','/v2/sandboxes',{
          templateID:template,timeout:Math.max(1,Math.floor(ttlMs/1000)),autoPause:false,autoResume:{enabled:false},pausedRetentionSeconds:3600,
          allow_internet_access:false,network:{allowPublicTraffic:false,exposeLocalhostPorts:false},
        },id);
        if(response.status!==201){discard(response);throw denied();}
        row.providerId=await readId(response);
        if(now()>=row.expiresAt)throw denied();
        row.state='active';
        return state(id,row);
      }catch{throw denied();}finally{row.busy=false;releaseAtExpiry(id,row);}
    },
    async pause(scope:SandboxScope,id:string){
      const row=at(scope,id);
      if(row.state!=='active'||now()>=row.expiresAt||!authorize(scope,'pause'))throw denied();
      row.busy=true;row.state='unconfirmed';
      try{
        const response=await request('POST','/sandboxes/'+row.providerId+'/pause');
        if(response.status!==204){discard(response);throw denied();}
        row.state='paused';return state(id,row);
      }catch{throw denied();}finally{row.busy=false;if(now()>=row.expiresAt)releaseAtExpiry(id,row);}
    },
    async resume(scope:SandboxScope,id:string){
      const row=at(scope,id),remaining=Math.floor((row.expiresAt-now())/1000);
      if(row.state!=='paused'||remaining<1||!authorize(scope,'resume'))throw denied();
      row.busy=true;row.state='unconfirmed';
      try{
        const response=await request('POST','/v2/sandboxes/'+row.providerId+'/connect',{timeout:remaining});
        if(response.status!==201){discard(response);throw denied();}
        if(await readId(response)!==row.providerId||now()>=row.expiresAt)throw denied();
        row.state='active';return state(id,row);
      }catch{throw denied();}finally{row.busy=false;if(now()>=row.expiresAt)releaseAtExpiry(id,row);}
    },
    async destroy(scope:SandboxScope,id:string){await remove(id,at(scope,id));},
  });
}
