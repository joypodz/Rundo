import {createHash} from 'node:crypto';
import {memoryStateBus,stateBusWorkerWake} from '@rundo/core';
import type {RundoPluginRegistry} from '@rundo/sdk';
import type {Stats} from 'node:fs';
import {lstat,open} from 'node:fs/promises';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {enrollLocalRuntime} from './local-enrollment.ts';
import type {AssetPreview} from '../gateway/assets-routes.ts';
import {createRuntimeApp} from './app.ts';
import {listenRuntimeLoopback} from './loopback.ts';
import {localDatabasePath} from './environment-overlay.ts';
import type {createDevBrowserAccess} from '../security/local-acceptance.ts';
import {errorCode,LocalStartupFailure,startupStep} from './startup-error.ts';

const invalid=()=>Error('本机生产运行端配置无效');

function assertPrivateDb(stat:Stats){
  if(!stat.isFile()||stat.uid!==process.getuid?.()||(stat.mode&0o077)!==0||stat.nlink!==1)throw invalid();
}

export async function inspectPrivateRuntimeDb(dir:string,databaseUrl?:string){
  const file=localDatabasePath(databaseUrl,dir)??join(dir,'runtime.sqlite');
  await startupStep('DATABASE_OPEN',async()=>{
    try{assertPrivateDb(await lstat(file));}
    catch(error){if(errorCode(error)!=='ENOENT')throw error;}
  });
}

export async function openPrivateRuntimeDb(dir:string,databaseUrl?:string){
  const file=localDatabasePath(databaseUrl,dir)??join(dir,'runtime.sqlite');
  try{
    const placeholder=await open(file,'wx',0o600);await placeholder.close();
  }catch(error){
    if(!(error instanceof Error&&'code' in error&&error.code==='EEXIST'))throw invalid();
  }
  assertPrivateDb(await lstat(file));
  return new DatabaseSync(file);
}

/** Explicit operator entry with a fixed local Agent and one enrolled physical workspace. */
export async function startLocalRuntime(config:unknown,plugins?:RundoPluginRegistry,databaseUrl?:string,acceptanceRedeem?:(code:unknown)=>boolean,
  browserAccess?:ReturnType<typeof createDevBrowserAccess>,devPreview?:AssetPreview){
  const enrolled=await enrollLocalRuntime(config,'sqlite');
  const db=await startupStep('DATABASE_OPEN',()=>openPrivateRuntimeDb(enrolled.directory,databaseUrl))
    .catch(error=>{enrolled.close();throw error;});
  const wake=stateBusWorkerWake(memoryStateBus());
  try{
    const runtime=createRuntimeApp({db,acceptanceRedeem,browserAccess,devPreview,plugins,onCommittedWork:wake.publish,ownerToken:enrolled.ownerToken,owner:enrolled.owner,agentReadiness:enrolled.agentReadiness,acpOptionSource:enrolled.acpOptionSource,rollback:enrolled.rollback,handoffSource:enrolled.handoffSource,handoffTarget:enrolled.handoffTarget,localExecutionAvailable:enrolled.localExecutionAvailable,driverId:'local-acp',
      modelChat:enrolled.modelChat,registeredAgents:enrolled.registeredAgents,
      privateSlackRuleWorkspace:enrolled.privateSlackRuleWorkspace,memoryWorkspace:enrolled.memoryWorkspace,enableReadReview:enrolled.allowRead,dingtalk:enrolled.dingtalk,slack:enrolled.slack,feishu:enrolled.feishu,telegram:enrolled.telegram,readArtifact:enrolled.readArtifact,enableTunnel:enrolled.deviceTunnel,orchestration:enrolled.orchestration?{workspace:enrolled.workspace}:undefined,
      hooks:{selectedEnrollment:enrolled.selectedEnrollment,bind:enrolled.bind,exclusiveWorkspaceReady:enrolled.exclusiveWorkspaceReady,onText(){},reconcileResult:enrolled.reconcileResult}});
    const listener=await listenRuntimeLoopback(runtime,enrolled.port,undefined,wake).catch(error=>{
      throw new LocalStartupFailure(errorCode(error)==='EADDRINUSE'?'PORT_IN_USE':'LISTENER');
    });
    let closing:Promise<void>|undefined;
    return Object.freeze({url:listener.url,pauseDev:runtime.pauseDev,desktopActivity:runtime.desktopActivity,desktopChat:runtime.desktopChat,
      desktopScope:createHash('sha256').update(JSON.stringify(['rundo-desktop-scope/v1',enrolled.owner.tenant,enrolled.owner.actor,
        enrolled.directory,enrolled.selectedEnrollment.configurationRevision])).digest('hex'),close(){
      enrolled.close();wake.close();
      return closing??=listener.close().finally(()=>db.close());
    }});
  }catch(error){enrolled.close();wake.close();db.close();throw error;}
}
