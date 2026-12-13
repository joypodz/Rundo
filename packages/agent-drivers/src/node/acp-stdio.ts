import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {setTimeout as pause} from 'node:timers/promises';
import {access,lstat,realpath} from 'node:fs/promises';
import {constants} from 'node:fs';
import {delimiter,isAbsolute} from 'node:path';
import {Readable,Writable} from 'node:stream';
import {client,methods,ndJsonStream,PROTOCOL_VERSION,RequestError,type ClientContext,type InitializeResponse,type RequestPermissionRequest,type RequestPermissionResponse} from '@agentclientprotocol/sdk/experimental/v2/unstable';

import {codexLaunchCurrent,type CodexLaunch} from './codex-launch.ts';
import {codexFailureClientMeta} from './codex-failure.ts';

export type LocalAgent=Readonly<{executable:string;args:readonly string[];cwd:string;codexLaunch?:CodexLaunch;searchPath?:readonly string[];maxRunMinutes?:number;maxFollowupTurns?:number;gitRollback?:'exclusive-worktree';codexFailureSignal?:true}>;
export const localAcpRunMinutes=Object.freeze({min:1,default:30,max:480});
// Additional approved session/prompt insertions only; the first instruction is not included.
export const localAcpFollowupTurns=Object.freeze({min:0,max:8});
export const acpAdmissionMs=30_000;

/** The pinned Codex bridge otherwise starts a second model turn to name a new
 * conversation. Set a constant, non-sensitive title only on our new session,
 * before sending any user text. A failed acknowledgement must stop admission. */
export async function prepareAcpEcho(agent:LocalAgent,ctx:ClientContext,init:InitializeResponse,sessionId:string,signal:AbortSignal){
  if(!agent.codexLaunch||init.info?.name!=='@agentclientprotocol/codex-acp')return false;
  if(init.capabilities?.session?.title){
    const result=await ctx.request(methods.agent.session.setTitle,{sessionId,title:'Rundo'},
      {cancellationSignal:signal,stopWaitingOnCancel:true});
    if(result.title!=='Rundo')throw Error('ACP 会话标题未确认');
  }
  return true;
}
const invalid=()=>Error('ACP 启动配置无效');
const control=/[\x00-\x1f\x7f]/;

/** Only the explicitly selected OpenAI HTTPS profile. A fresh provider key
 * prevents local config merging an existing entry's URL, headers or auth.
 * Leave endpoint selection and credentials to the native Codex login. */
function codexEnvironment(files:CodexLaunch|undefined){
  if(files?.transport===undefined)return files?.native?{CODEX_PATH:files.native.path}:{};
  if(!files.native||files.transport!=='openai-https')throw invalid();
  const key='rundo-https-'+randomUUID();
  return {CODEX_PATH:files.native.path,CODEX_CONFIG:JSON.stringify({
    model_provider:key,model_providers:{[key]:{
      name:'OpenAI',wire_api:'responses',requires_openai_auth:true,supports_websockets:false,
    }},
  })};
}

function processGroupGone(pid:number|undefined){
  if(!Number.isSafeInteger(pid)||pid===undefined||pid<=1)return false;
  try{process.kill(-pid,0);return false;}
  catch(error){return error instanceof Error&&'code' in error&&error.code==='ESRCH';}
}

/** All stdio calls share the same pinned executable, environment, bound and cleanup. */
async function withLocalAcpTransport<T>(option:LocalAgent,timeoutMs:number,signal:AbortSignal|undefined,
  op:(stream:ReturnType<typeof ndJsonStream>,stop:AbortSignal)=>Promise<T>,launchAuthorized?:()=>boolean,beforeLaunch?:()=>void,onWorkerExit?:()=>void,commitLaunch?:(signal:AbortSignal)=>Promise<boolean>){
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>localAcpRunMinutes.max*60_000)throw invalid();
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
  beforeLaunch?.();
  // The Git snapshot can take time; never rely on the earlier authorization after it.
  if(launchAuthorized&&!allowed())throw invalid();
  stop.throwIfAborted();
  // A durable grant is consumed after the filesystem/Git preparation, not at queue lookup.
  if(commitLaunch){
    if(await commitLaunch(stop)!==true)throw invalid();
    if(!launchAuthorized||!allowed())throw invalid();
    stop.throwIfAborted();
  }
  const isolateForProof=onWorkerExit!==undefined&&(process.platform==='linux'||process.platform==='darwin');
  // Recheck both physical pins after the last await, including probes not tied to a task.
  const files=option.codexLaunch;
  if(files&&!codexLaunchCurrent(files,args))throw invalid();
  const child=spawn(option.executable,args,{cwd:option.cwd,shell:false,windowsHide:true,detached:isolateForProof,
    stdio:['pipe','pipe','ignore'],env:{PATH:paths.join(delimiter),LANG:'C.UTF-8',...codexEnvironment(files)}});
  const closed=once(child,'close').catch(()=>[]);
  const terminate=()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();};
  stop.addEventListener('abort',terminate,{once:true});
  const lease=launchAuthorized?setInterval(()=>{if(!allowed())authority.abort(invalid());},100):undefined;
  lease?.unref();
  try{
    const stream=ndJsonStream(Writable.toWeb(child.stdin),Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
      {maxMessageBytes:64*1024});
    const out=await op(stream,stop);
    stop.throwIfAborted();
    return out;
  }finally{
    clearInterval(lease);stop.removeEventListener('abort',terminate);
    terminate();
    const kill=setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');},500);
    try{
      if(!isolateForProof)await closed;
      else{
        // A descendant can inherit stdio after the main PID exits. Don't mistake a timeout
        // for close, and don't send a kill signal to the group to manufacture a drain proof.
        const observed=await Promise.race([closed,pause(750,undefined,{ref:false})]);
        if(observed&&(typeof observed[0]==='number'||typeof observed[1]==='string')&&processGroupGone(child.pid))
          onWorkerExit?.();
        child.stdin.destroy();child.stdout.destroy();
      }
    }finally{clearTimeout(kill);}
  }
}

export function withLocalAcpV2<T>(option:LocalAgent,timeoutMs:number,signal:AbortSignal|undefined,
  op:(context:ClientContext,init:InitializeResponse,stop:AbortSignal,admission:AbortSignal,observeAuth:ObserveAuth)=>Promise<T>,
  permission?:(request:RequestPermissionRequest,signal:AbortSignal)=>Promise<RequestPermissionResponse>,
  launchAuthorized?:()=>boolean,beforeLaunch?:()=>void,onWorkerExit?:()=>void,commitLaunch?:(signal:AbortSignal)=>Promise<boolean>){
  return withLocalAcpTransport(option,timeoutMs,signal,(stream,stop)=>{
    const protocol=client({name:'rundo'});
    // Bound initialization and insertion without imposing this short deadline on the accepted turn.
    const admission=AbortSignal.any([stop,AbortSignal.timeout(acpAdmissionMs)]);
    let state:KnownAuthentication|undefined;
    const reported=Promise.withResolvers<void>();
    // Some ACP peers answer auth/status from an initially empty cache, then send
    // the authoritative result asynchronously on this same connection.
    protocol.onNotification(methods.client.auth.statusUpdate,notice=>{
      state=knownAuthentication(notice.params.state);
      if(state)reported.resolve();
    });
    const observeAuth:ObserveAuth=async signal=>{
      signal.throwIfAborted();
      if(state)return state;
      const timer=new AbortController();
      try{
        // The pinned bridge returns a cold cache first. Allow a slow desktop
        // startup to publish its own status within the caller's absolute bound.
        const waitMs=option.codexLaunch?8_000:2_500;
        await Promise.race([reported.promise,pause(waitMs,undefined,{signal:AbortSignal.any([signal,timer.signal]),ref:false})]);
        signal.throwIfAborted();
        return state??'unknown';
      }finally{timer.abort();}
    };
    protocol.onRequest(methods.client.session.requestPermission,request=>permission?.(request.params,AbortSignal.any([stop,request.signal]))??{outcome:{outcome:'cancelled'}});
    return protocol.connectWith(stream,async ctx=>{
      const response=await ctx.request(methods.agent.initialize,{
        protocolVersion:PROTOCOL_VERSION,info:{name:'rundo',version:'0.1.0'},
        capabilities:option.codexFailureSignal?{_meta:codexFailureClientMeta()}:{},
      },{cancellationSignal:admission,stopWaitingOnCancel:true});
      admission.throwIfAborted();
      if(response.protocolVersion!==PROTOCOL_VERSION||PROTOCOL_VERSION!==2)throw Error('本地 Agent 不支持 ACP v2');
      return op(ctx,response,stop,admission,observeAuth);
    });
  },launchAuthorized,beforeLaunch,onWorkerExit,commitLaunch);
}

export type AcpReadiness=Readonly<{
  handshake:'confirmed'|'unconfirmed'|'version_mismatch';
  authentication:'authenticated'|'unauthenticated'|'not_required'|'unknown';
}>;
type KnownAuthentication=Exclude<AcpReadiness['authentication'],'unknown'>;
type ObserveAuth=(signal:AbortSignal)=>Promise<AcpReadiness['authentication']>;
const knownAuthentication=(value:unknown):KnownAuthentication|undefined=>
  value==='authenticated'||value==='unauthenticated'||value==='not_required'?value:undefined;

/** Only classify the error of session/new, not an identically worded status or prompt failure. */
export function isAcpNewSessionAuthRequired(error:unknown){
  return error instanceof RequestError&&error.code===-32000;
}

function advertisesAuthStatus(init:InitializeResponse){
  const value=init.capabilities?.auth?.status;
  return Boolean(value&&typeof value==='object'&&!Array.isArray(value));
}

async function readAcpAuthentication(ctx:ClientContext,signal:AbortSignal,observeAuth:ObserveAuth):Promise<AcpReadiness['authentication']>{
  const status=await ctx.request(methods.agent.auth.status,{},{
    cancellationSignal:signal,stopWaitingOnCancel:true,
  });
  signal.throwIfAborted();
  // Keep only the state. The provider's account identities and diagnostics are not copied.
  return knownAuthentication(status.state)??await observeAuth(signal);
}

/** The method list advertises how to sign in, not whether sign-in is still required.
 * Check advertised status on this exact, approved process before opening a session.
 * Never invoke login or pass a credential; unknown status is not authentication evidence. */
export async function acpSessionAdmission(ctx:ClientContext,init:InitializeResponse,signal:AbortSignal,observeAuth:ObserveAuth):Promise<'allow'|'login-required'|'unconfirmed'>{
  if(!init.capabilities?.session)return 'unconfirmed';
  // Without auth capabilities the adapter can still accept session/new. An advertised
  // sign-in method alone, however, proves neither an active login nor its absence.
  if(!advertisesAuthStatus(init))return init.authMethods?.length?'unconfirmed':'allow';
  try{
    const state=await readAcpAuthentication(ctx,signal,observeAuth);
    if(state==='unauthenticated')return 'login-required';
    return state==='authenticated'||state==='not_required'?'allow':'unconfirmed';
  }catch{
    // A timeout or method error (even -32000 on auth/status) does not attest login state.
    return 'unconfirmed';
  }
}
export async function allowsAcpSession(ctx:ClientContext,init:InitializeResponse,signal:AbortSignal,observeAuth:ObserveAuth){
  return await acpSessionAdmission(ctx,init,signal,observeAuth)==='allow';
}

export async function inspectEnrolledAcpReadiness(option:LocalAgent,signal:AbortSignal,launchAuthorized:()=>boolean):Promise<AcpReadiness>{
  let handshake:AcpReadiness['handshake']='unconfirmed';
  let authentication:AcpReadiness['authentication']='unknown';
  try{
    await withLocalAcpV2(option,4500,signal,async(ctx,init,stop,_admission,observeAuth)=>{
      handshake='confirmed';
      if(advertisesAuthStatus(init))authentication=await readAcpAuthentication(ctx,stop,observeAuth);
      // codex-acp reports any named provider as an authenticated gateway,
      // even with an empty login. Only session/new asks the native app-server
      // for the actual account. A readiness check must never open a session.
      if(option.codexLaunch?.transport==='openai-https'&&authentication!=='unauthenticated')authentication='unknown';
    },undefined,launchAuthorized);
  }catch(error){
    // The SDK rejects an incompatible initialize response before invoking the
    // callback. Keep its structured version diagnostic, never provider text.
    if(handshake==='unconfirmed'&&!signal.aborted&&error instanceof RequestError&&error.code===-32600){
      const data=error.data;
      if(data&&typeof data==='object'&&'expectedProtocolVersion' in data&&data.expectedProtocolVersion===2&&
        'receivedProtocolVersion' in data&&data.receivedProtocolVersion===1)handshake='version_mismatch';
    }
    // A timeout, method error or cancellation is not evidence of login.
    authentication='unknown';
  }
  return {handshake,authentication};
}

/** Handshake against an explicitly selected local executable; never discovers or runs credentials. */
export function inspectLocalAcpV2(option:LocalAgent,signal?:AbortSignal){
  return withLocalAcpV2(option,3000,signal,async()=>({protocolVersion:2 as const,authenticationChecked:false as const}));
}
