import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {access,lstat,realpath} from 'node:fs/promises';
import {constants} from 'node:fs';
import {delimiter,isAbsolute} from 'node:path';
import {Readable,Writable} from 'node:stream';
import {client,methods,ndJsonStream,PROTOCOL_VERSION,type ClientContext,type InitializeResponse,type RequestPermissionRequest,type RequestPermissionResponse} from '@agentclientprotocol/sdk/experimental/v2';

export type LocalAgent=Readonly<{executable:string;args:readonly string[];cwd:string;searchPath?:readonly string[]}>;
const invalid=()=>Error('ACP 启动配置无效');
const control=/[\x00-\x1f\x7f]/;

/** Owns the child and connection for one bounded trusted adapter operation. */
export async function withLocalAcpV2<T>(option:LocalAgent, timeoutMs:number,signal:AbortSignal|undefined,
  op:(context:ClientContext,init:InitializeResponse,stop:AbortSignal)=>Promise<T>,
  permission?:(request:RequestPermissionRequest,signal:AbortSignal)=>Promise<RequestPermissionResponse>,
  launchAuthorized?:()=>boolean){
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>120_000)throw invalid();
  if(!isAbsolute(option.executable)||!isAbsolute(option.cwd)||control.test(option.executable)||control.test(option.cwd)||
     !Array.isArray(option.args)||option.args.length>24||option.args.some(x=>typeof x!=='string'||x.length>1024||control.test(x)))
    throw invalid();
  const args=[...option.args];
  if(await realpath(option.executable)!==option.executable||await realpath(option.cwd)!==option.cwd||
    !(await lstat(option.executable)).isFile()||!(await lstat(option.cwd)).isDirectory())throw invalid();
  const paths=option.searchPath===undefined?[]:option.searchPath;
  if(!Array.isArray(paths)||paths.length>8||new Set(paths).size!==paths.length)throw invalid();
  for(const path of paths){
    if(typeof path!=='string'||!isAbsolute(path)||control.test(path)||path.includes(delimiter)||
      await realpath(path)!==path)throw invalid();
    const stat=await lstat(path,{bigint:true});
    if(!stat.isDirectory()||(stat.mode&0o022n)!==0n)throw invalid();
  }
  await access(option.executable,constants.X_OK);
  const deadline=AbortSignal.timeout(timeoutMs),authority=new AbortController();
  const stop=AbortSignal.any([...(signal?[signal]:[]),deadline,authority.signal]);
  stop.throwIfAborted();
  const allowed=()=>{
    try{return launchAuthorized?.()===true;}catch{return false;}
  };
  // All asynchronous file checks above may have crossed a revocation. No await separates this check and spawn.
  if(launchAuthorized&&!allowed())throw invalid();
  const child=spawn(option.executable,args,{cwd:option.cwd,shell:false,windowsHide:true,
    stdio:['pipe','pipe','ignore'],env:{PATH:paths.join(delimiter),LANG:'C.UTF-8'}});
  const closed=once(child,'close').catch(()=>[]);
  const terminate=()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();};
  stop.addEventListener('abort',terminate,{once:true});
  const lease=launchAuthorized?setInterval(()=>{if(!allowed())authority.abort(invalid());},100):undefined;
  lease?.unref();
  try{
    const protocol=client({name:'rundo'});
    protocol.onRequest(methods.client.session.requestPermission,request=>permission?.(request.params,AbortSignal.any([stop,request.signal]))??{outcome:{outcome:'cancelled'}});
    const stream=ndJsonStream(Writable.toWeb(child.stdin),Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
      {maxMessageBytes:64*1024});
    return await protocol.connectWith(stream,async ctx=>{
      const response=await ctx.request(methods.agent.initialize,{
        protocolVersion:PROTOCOL_VERSION,info:{name:'rundo',version:'0.1.0'},capabilities:{},
      },{cancellationSignal:stop,stopWaitingOnCancel:true});
      stop.throwIfAborted();
      if(response.protocolVersion!==PROTOCOL_VERSION||PROTOCOL_VERSION!==2)throw Error('本地 Agent 不支持 ACP v2');
      const out=await op(ctx,response,stop);
      stop.throwIfAborted();
      return out;
    });
  }finally{
    clearInterval(lease);stop.removeEventListener('abort',terminate);
    terminate();
    const kill=setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');},500);
    try{await closed;}finally{clearTimeout(kill);}
  }
}

/** Handshake against an explicitly selected local executable; never discovers or runs credentials. */
export function inspectLocalAcpV2(option:LocalAgent,signal?:AbortSignal){
  return withLocalAcpV2(option,3000,signal,async()=>({protocolVersion:2 as const,authenticationChecked:false as const}));
}
