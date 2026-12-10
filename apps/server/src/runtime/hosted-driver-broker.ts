import {fork} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import type {Driver} from '@rundo/agent-drivers';
import {RemoteStatus} from '@rundo/protocol/execution';
import {brokerError,capabilities,encode,external,frames,maxPending,reply,request,result,type Operation} from './hosted-driver-wire.ts';

type Pending={op:Operation['op'];resolve(value:unknown):void;reject(error:Error):void;timer:ReturnType<typeof setTimeout>};

/** Isolate a trusted provider's module/init/method failures from the server process.
 * This is not a sandbox: the child has the same OS identity, filesystem and network. */
export async function startHostedDriverBroker(init:Extract<Operation,{op:'init'}>,timeoutMs=15_000){
  if(!Number.isInteger(timeoutMs)||timeoutMs<100||timeoutMs>60_000)throw brokerError();
  const cwd=await mkdtemp(join(await realpath(tmpdir()),'rundo-hosted-'));
  const spawn=()=>fork(new URL('./hosted-driver-child.ts',import.meta.url),[],{cwd,env:{},
    execArgv:['--max-old-space-size=128'],stdio:['pipe','ignore','ignore','pipe','ipc']});
  const child=await Promise.resolve().then(spawn).catch(async()=>{await rm(cwd,{recursive:true,force:true});throw brokerError();});
  const nonce=randomUUID(),pending=new Map<number,Pending>();let seq=0,dead=false;
  const exited=Promise.withResolvers<void>();
  function stop(){
    if(dead)return;dead=true;
    for(const call of pending.values()){clearTimeout(call.timer);call.reject(brokerError());}
    pending.clear();
    // Never respawn here. A start can have reached the provider before its reply was lost.
    child.stdin?.destroy();if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
  }
  child.once('error',stop);child.once('exit',stop);
  child.once('close',()=>{stop();exited.resolve();});
  child.stdin?.on('error',stop);
  const closed=exited.promise.then(()=>rm(cwd,{recursive:true,force:true}));
  void closed.catch(()=>{});
  const close=()=>{stop();return closed;};
  const out=child.stdio[3];
  if(!(out instanceof Readable)||!child.stdin){await close();throw brokerError();}
  frames(out,value=>{
    const message=reply.parse(value),call=pending.get(message.seq);
    if(message.nonce!==nonce||!call)throw brokerError();
    const response=message.ok?result(call.op,message.value):undefined;
    pending.delete(message.seq);clearTimeout(call.timer);
    if(message.ok)call.resolve(response);else call.reject(brokerError());
  },stop);
  function invoke(operation:Operation){
    if(dead||pending.size>=maxPending)throw brokerError();
    const id=seq+1;
    const data=encode(request.parse({v:1,nonce,seq:id,operation}));
    seq=id;
    return new Promise<unknown>((resolve,reject)=>{
      pending.set(id,{op:operation.op,resolve,reject,timer:setTimeout(stop,timeoutMs)});
      child.stdin!.write(data,error=>{if(error)stop();});
    });
  }
  try{
    const caps=Object.freeze(capabilities.parse(await invoke(init)));
    const driver:Driver=Object.freeze({
      capabilities:caps,
      async start(r,principal){if(!principal)throw brokerError();return external.parse(await invoke({op:'start',request:r,principal}));},
      async getStatus(externalId){return RemoteStatus.parse(await invoke({op:'status',externalId}));},
      ...(caps.recoveryLookup?{async lookup(key:string){return external.nullable().parse(await invoke({op:'lookup',key}))??undefined;}}:{}),
      ...(caps.cancellation?{async requestCancel(externalId:string,key:string){await invoke({op:'cancel',externalId,key});}}:{}),
    } satisfies Driver);
    return {driver,close,acceptsNewRun:()=>!dead&&pending.size<maxPending};
  }catch{await close();throw brokerError();}
}
