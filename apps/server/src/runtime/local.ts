import {memoryStateBus,stateBusWorkerWake} from '@rundo/core';
import type {RundoPluginRegistry} from '@rundo/sdk';
import {lstat,open} from 'node:fs/promises';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {enrollLocalRuntime} from './local-enrollment.ts';
import {createRuntimeApp} from './app.ts';
import {listenRuntimeLoopback} from './loopback.ts';
import {localDatabasePath} from './environment-overlay.ts';

const invalid=()=>Error('本机生产运行端配置无效');

export async function openPrivateRuntimeDb(dir:string,databaseUrl?:string){
  const file=localDatabasePath(databaseUrl,dir)??join(dir,'runtime.sqlite');
  try{
    const placeholder=await open(file,'wx',0o600);await placeholder.close();
  }catch(error){
    if(!(error instanceof Error&&'code' in error&&error.code==='EEXIST'))throw invalid();
  }
  const check=await lstat(file);
  if(!check.isFile()||check.uid!==process.getuid?.()||(check.mode&0o077)!==0||check.nlink!==1)throw invalid();
  return new DatabaseSync(file);
}

/** Explicit operator entry with a fixed local Agent and one enrolled physical workspace. */
export async function startLocalRuntime(config:unknown,plugins?:RundoPluginRegistry,databaseUrl?:string,acceptanceRedeem?:(code:unknown)=>boolean){
  const enrolled=await enrollLocalRuntime(config);
  const db=await openPrivateRuntimeDb(enrolled.directory,databaseUrl),wake=stateBusWorkerWake(memoryStateBus());
  try{
    const runtime=createRuntimeApp({db,acceptanceRedeem,plugins,onCommittedWork:wake.publish,ownerToken:enrolled.ownerToken,owner:enrolled.owner,agentReadiness:enrolled.agentReadiness,rollback:enrolled.rollback,handoffSource:enrolled.handoffSource,localExecutionAvailable:enrolled.localExecutionAvailable,driverId:'local-acp',
      memoryWorkspace:enrolled.memoryWorkspace,enableReadReview:enrolled.allowRead,slack:enrolled.slack,feishu:enrolled.feishu,telegram:enrolled.telegram,readArtifact:enrolled.readArtifact,enableTunnel:enrolled.deviceTunnel,orchestration:enrolled.orchestration?{workspace:enrolled.workspace}:undefined,
      hooks:{bind:enrolled.bind,exclusiveWorkspaceReady:enrolled.exclusiveWorkspaceReady,onText(){},reconcileResult:enrolled.reconcileResult}});
    const listener=await listenRuntimeLoopback(runtime,enrolled.port,undefined,wake);
    let closing:Promise<void>|undefined;
    return Object.freeze({url:listener.url,close(){
      enrolled.close();wake.close();
      return closing??=listener.close().finally(()=>db.close());
    }});
  }catch(error){enrolled.close();wake.close();db.close();throw error;}
}
