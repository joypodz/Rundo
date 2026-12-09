import {constants} from 'node:fs';
import {open,realpath} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {daemonRuntimeLaunch,daemonRuntimePreflight,daemonRuntimeStatus,localLaunchGrant,localTaskId,type LocalLaunchGrant,type LocalTaskOperation,type LocalTaskStatus} from './runtime-bridge.ts';
import {tunnelClient,type TunnelCommand} from './sse-post-client.ts';
import {tunnelRelay} from './tunnel-relay.ts';
import {openRelayJournal} from './tunnel-journal.ts';

type Binding=Readonly<{remoteTaskId:string;localTaskId:string;allowCancel:boolean;dispatch?:LocalLaunchGrant;observe?:true;readOnlyStatus?:true}>;
type RelayConfig=Readonly<{
  origin:string;nodeId:string;leaseId:string;token:string;port:number;
  lastCommand:number;lastEvent:number;bindings:readonly Binding[];reportReadiness?:true;
}>;
const fail=()=>Error('设备桥配置或操作未确认');
const identifier=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/;
const secret=/^[a-f0-9]{64}$/;
const numeric=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
function record(value:unknown):value is Record<string,unknown>{
  return !!value&&typeof value==='object'&&!Array.isArray(value);
}

export function parseRelayConfig(value:unknown):RelayConfig{
  if(!record(value)||Object.keys(value).length!==8+Number(Object.hasOwn(value,'reportReadiness'))||
    (Object.hasOwn(value,'reportReadiness')&&value.reportReadiness!==true))throw fail();
  const {origin,nodeId,leaseId,token,port,lastCommand,lastEvent,bindings}=value;
  if(typeof origin!=='string'||origin.length>512||typeof nodeId!=='string'||!identifier.test(nodeId)||
    typeof leaseId!=='string'||!identifier.test(leaseId)||typeof token!=='string'||!secret.test(token)||
    !numeric(port)||port===0||port>65535||!numeric(lastCommand)||!numeric(lastEvent)||
    !Array.isArray(bindings)||!bindings.length||bindings.length>32)throw fail();
  const parsed=new URL(origin);
  if(parsed.protocol!=='https:'||parsed.origin!==origin)throw fail();
  const entries:Binding[]=[];
  for(const item of bindings){
    if(!record(item)||Object.keys(item).length!==3+Number(Object.hasOwn(item,'dispatch'))+Number(Object.hasOwn(item,'observe'))+Number(Object.hasOwn(item,'readOnlyStatus'))||
      (Object.hasOwn(item,'readOnlyStatus')&&(item.readOnlyStatus!==true||item.allowCancel!==false||
        Object.hasOwn(item,'dispatch')||Object.hasOwn(item,'observe')))||
      (Object.hasOwn(item,'dispatch')&&!localLaunchGrant(item.dispatch))||
      (Object.hasOwn(item,'observe')&&(item.observe!==true||!localLaunchGrant(item.dispatch)))||!localTaskId(item.remoteTaskId)||!localTaskId(item.localTaskId)||
      typeof item.allowCancel!=='boolean'||entries.some(b=>b.remoteTaskId===item.remoteTaskId||b.localTaskId===item.localTaskId))throw fail();
    entries.push(Object.freeze({remoteTaskId:item.remoteTaskId,localTaskId:item.localTaskId,allowCancel:item.allowCancel,
      ...(localLaunchGrant(item.dispatch)?{dispatch:Object.freeze({...item.dispatch})}:{}),...(item.observe===true?{observe:true as const}:{}),
      ...(item.readOnlyStatus===true?{readOnlyStatus:true as const}:{})}));
  }
  return Object.freeze({origin,nodeId,leaseId,token,port,lastCommand,lastEvent,bindings:Object.freeze(entries),
    ...(value.reportReadiness===true?{reportReadiness:true as const}:{})});
}

type LocalRuntime=(id:string,operation?:LocalTaskOperation)=>Promise<LocalTaskStatus|undefined>;
type LocalLaunch=ReturnType<typeof daemonRuntimeLaunch>;
export function scopedDeviceAction(config:RelayConfig,local:LocalRuntime,launch?:LocalLaunch){
  return async(command:Readonly<TunnelCommand>,stop:AbortSignal):Promise<'accepted'|'refused'>=>{
    if(stop.aborted||command.nodeId!==config.nodeId||command.leaseId!==config.leaseId)return 'refused';
    const binding=config.bindings.find(entry=>entry.remoteTaskId===command.taskId);
    // Remote commands never provide a prompt, local approval identifier, or local owner credential.
    if(!binding||binding.readOnlyStatus||command.kind==='TASK_STEER'||command.kind==='TASK_OBSERVE')return 'refused';
    if(command.kind==='TASK_DISPATCH'){
      if(binding.dispatch){
        if(!launch)throw fail();
        const receipt=await launch(binding.localTaskId,binding.dispatch);
        if(!receipt)throw fail(); // A local approval might already be committed. Freeze on uncertainty.
        return receipt;
      }
      const task=await local(binding.localTaskId);
      return task?.id===binding.localTaskId&&task.state==='running'&&!task.cancellationRequested?'accepted':'refused';
    }
    if(command.kind!=='TASK_CANCEL'||!binding.allowCancel)return 'refused';
    const status=await local(binding.localTaskId,'cancel');
    // The request might have been applied before transport failed; freeze rather than replay.
    if(!status||status.id!==binding.localTaskId)throw fail();
    return status.cancellationRequested||status.state==='cancelled'?'accepted':'refused';
  };
}

export function scopedDeviceObservation(config:RelayConfig,local:LocalRuntime){
  return (command:Readonly<TunnelCommand>)=>{
    if(command.nodeId!==config.nodeId||command.leaseId!==config.leaseId)return undefined;
    const binding=config.bindings.find(entry=>entry.remoteTaskId===command.taskId&&
      (command.kind==='TASK_OBSERVE'?entry.readOnlyStatus===true:command.kind==='TASK_DISPATCH'&&entry.observe===true));
    if(!binding)return undefined;
    return async()=>{
      const task=await local(binding.localTaskId);
      if(task?.id!==binding.localTaskId)return undefined;
      const {state}=task;
      if(state==='running'||state==='succeeded'||state==='failed'||state==='cancelled')return state;
      return undefined;
    };
  };
}

async function readPrivate(path:string){
  if(!isAbsolute(path)||process.getuid===undefined||await realpath(path)!==path)throw fail();
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=await file.stat();
    if(!stat.isFile()||stat.uid!==process.getuid()||(stat.mode&0o077)!==0||stat.nlink!==1||stat.size<1||stat.size>16_384)throw fail();
    const bytes=Buffer.alloc(16_385);
    let used=0;
    while(used<bytes.length){
      const read=await file.read(bytes,used,bytes.length-used,used);
      if(read.bytesRead===0)break;
      used+=read.bytesRead;
    }
    if(used!==stat.size)throw fail();
    return parseRelayConfig(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,used))));
  }finally{await file.close();}
}

export async function reportDeviceReadiness(config:RelayConfig,preflight:ReturnType<typeof daemonRuntimePreflight>,
  transport:Pick<ReturnType<typeof tunnelClient>,'readinessChallenge'|'reportReadiness'>,signal:AbortSignal){
  signal.throwIfAborted();
  const challenge=await transport.readinessChallenge(signal);
  const pinned=config.bindings.flatMap(binding=>binding.dispatch?[{taskId:binding.localTaskId,...binding.dispatch}]:[]);
  const ready=new Set(pinned.length?await preflight(pinned):[]);
  signal.throwIfAborted();
  // Report only the server-side IDs. The approval grant and local IDs never leave the loopback bridge.
  const taskIds=config.bindings.filter(binding=>binding.dispatch&&ready.has(binding.localTaskId)).map(binding=>binding.remoteTaskId);
  await transport.reportReadiness(challenge,taskIds,signal);
}

export async function runDeviceRelay(path:string,localToken:string){
  let stop:AbortController|undefined,journal:Awaited<ReturnType<typeof openRelayJournal>>|undefined;
  let readiness:Promise<void>|undefined;
  const finish=()=>stop?.abort();
  try{
    const config=await readPrivate(path);
    const local=daemonRuntimeStatus(String(config.port),localToken);
    if(!local)throw fail();
    const transport=tunnelClient(config.origin,{nodeId:config.nodeId,leaseId:config.leaseId},config.token);
    journal=await openRelayJournal(path,JSON.stringify(config));
    const relay=tunnelRelay(transport,{journal,lastCommand:config.lastCommand,lastEvent:config.lastEvent,observe:scopedDeviceObservation(config,local),apply:scopedDeviceAction(config,local,daemonRuntimeLaunch(String(config.port),localToken))});
    stop=new AbortController();
    process.once('SIGINT',finish);process.once('SIGTERM',finish);
    if(config.reportReadiness){
      const signal=stop.signal,preflight=daemonRuntimePreflight(String(config.port),localToken);
      readiness=(async()=>{
        while(!signal.aborted){
          try{await reportDeviceReadiness(config,preflight,transport,signal);}catch{/* Missing hints do not stop the relay or its tasks. */}
          try{await wait(4000,undefined,{signal,ref:false});}catch{return;}
        }
      })();
    }
    await relay.run(stop.signal);
    return {stopped:true,lastCommand:relay.lastCommand};
  }catch{throw fail();}
  finally{stop?.abort();await readiness;process.off('SIGINT',finish);process.off('SIGTERM',finish);journal?.close();}
}
