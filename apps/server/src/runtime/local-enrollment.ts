import {localAgentId,localAgentLabel} from '@rundo/protocol';
import type {AcpOptionSource} from '../gateway/acp-options.ts';
import type {AcpSetting} from '@rundo/protocol/acp-web';
import type {RegisteredAgent} from './agent-directory.ts';
import {codexLaunchCurrent,isCodexPermissionBridge} from '@rundo/agent-drivers/node/codex-launch';
import {LocalModelChat} from '../gateway/model-chat.ts';
import {createHash} from 'node:crypto';
import {accessSync,constants,lstatSync} from 'node:fs';
import {lstat,realpath} from 'node:fs/promises';
import {delimiter,isAbsolute,join,parse} from 'node:path';
import {z} from 'zod';
import {readLocalToken} from '@rundo/protocol/local-token';
import {inspectEnrolledAcpOptions,inspectEnrolledAcpReadiness,localAcpFollowupTurns,localAcpRunMinutes,type LocalAgent,type WorkspaceGrant} from '@rundo/agent-drivers/node';
import type {EnrolledHandoffTarget,HandoffRuntimeRegistration} from './handoff-acp-worker.ts';
import {gitRollbackAvailability,reviewAutomaticGitRollback} from '@rundo/agent-drivers/node/git-rollback';
import type {Principal,RemoteStatus} from '@rundo/protocol';
import {RuntimeFeishuRegistration,RuntimeTelegramRegistration} from '../gateway/channel-intake.ts';
import {RuntimeDingTalkRegistration} from '../gateway/dingtalk.ts';
import {RuntimeSlackRegistration} from '../gateway/slack.ts';
import {runtimeArtifactReader} from './artifact-reader.ts';
import {errorCode,LocalStartupFailure,startupStep,type StartupCode} from './startup-error.ts';

const invalid=()=>Error('本机生产运行端配置无效');
const control=/[\x00-\x1f\x7f]/;
const localPath=z.string().max(4096).refine(x=>isAbsolute(x)&&!control.test(x)&&parse(x).root!==x);
const identifier=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);
const filePin=z.strictObject({path:localPath,revision:z.string().regex(/^[0-9a-f]{64}$/)});
const localLaunch=z.strictObject({
  codexLaunch:z.strictObject({adapter:filePin,native:filePin.optional(),transport:z.literal('openai-https').optional()})
    .refine(files=>!files.transport||!!files.native).optional(),
  label:z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9 ._()-]{0,47}$/).optional(),
  executable:localPath,args:z.array(z.string().max(1024).refine(x=>!control.test(x))).max(24),
  maxRunMinutes:z.number().int().min(localAcpRunMinutes.min).max(localAcpRunMinutes.max).optional(),
  searchPath:z.array(localPath.refine(path=>!path.includes(delimiter))).max(8).optional(),
});
const additional=localLaunch.extend({
  id:localAgentId,label:localAgentLabel,
  maxFollowupTurns:z.number().int().min(localAcpFollowupTurns.min).max(localAcpFollowupTurns.max).optional(),
});
const definitions=z.strictObject({
  additionalAgents:z.array(additional).min(1).max(7).optional(),
  modelChat:LocalModelChat.optional(),
  directory:localPath,owner:identifier,tenant:identifier,port:z.number().int().min(0).max(65_535),readApproval:z.boolean().optional(),orchestration:z.boolean().optional(),deviceTunnel:z.boolean().optional(),privateSlackRuleWorkspace:identifier.optional(),artifacts:z.boolean().optional(),memories:z.boolean().optional(),
  dingtalk:RuntimeDingTalkRegistration.optional(),slack:RuntimeSlackRegistration.optional(),feishu:RuntimeFeishuRegistration.optional(),telegram:RuntimeTelegramRegistration.optional(),
  agent:localLaunch.extend({workspace:identifier,root:localPath,
    maxFollowupTurns:z.number().int().min(localAcpFollowupTurns.min).max(localAcpFollowupTurns.max).optional(),
    gitRollback:z.literal('exclusive-worktree').optional(),handoffExitProof:z.boolean().optional(),codexFailureSignal:z.literal('air-v1').optional()}),
  handoff:localLaunch.extend({agentId:identifier,policy:z.literal('same-host-unrestricted'),onRateLimit:z.literal('review').optional(),recordRateLimitConsent:z.literal(true).optional(),authorizeRateLimitFallback:z.literal(true).optional(),onRepeatedFailure:z.literal('review').optional()}).optional(),
});
export type LocalRuntimeConfig=z.input<typeof definitions>;

export async function enrollLocalRuntime(config:unknown,backend?:'sqlite'){
  const parsed=definitions.safeParse(config);
  if(!parsed.success){
    const path=parsed.error.issues[0]?.path;
    const field=path?.[0]==='agent'?path[1]:undefined;
    const code:StartupCode=field==='root'?'WORKSPACE_PATH':field==='executable'?'AGENT_PATH':
      field==='searchPath'?'AGENT_SEARCH':'CONFIG_FIELDS';
    throw new LocalStartupFailure(code);
  }
  if(process.getuid===undefined||parsed.data.agent.handoffExitProof===true&&!['linux','darwin'].includes(process.platform))
    throw new LocalStartupFailure('CONFIG_FIELDS');
  const {directory,owner,tenant,port,agent:entry,additionalAgents}=parsed.data;
  if(additionalAgents&&(backend!=='sqlite'||entry.gitRollback||entry.handoffExitProof||parsed.data.handoff||
    new Set(additionalAgents.map(x=>x.id)).size!==additionalAgents.length||
    new Set([entry.label??'本机已登记的 Agent',...additionalAgents.map(x=>x.label)].map(x=>x.toLowerCase())).size!==additionalAgents.length+1))
    throw new LocalStartupFailure('CONFIG_FIELDS');
  if(parsed.data.feishu?.reviewedTurnWorkspace&&(backend!=='sqlite'||parsed.data.feishu.reviewedTurnWorkspace!==entry.workspace||
    (!entry.handoffExitProof&&!parsed.data.orchestration)))throw new LocalStartupFailure('CONFIG_FIELDS');
  if(parsed.data.modelChat&&backend!=='sqlite')throw new LocalStartupFailure('CONFIG_FIELDS');
  const privateSlackRuleWorkspace=parsed.data.privateSlackRuleWorkspace;
  if(privateSlackRuleWorkspace!==undefined&&(backend!=='sqlite'||!parsed.data.slack||!parsed.data.memories||
    privateSlackRuleWorkspace!==entry.workspace||entry.workspace==='default'))throw new LocalStartupFailure('CONFIG_FIELDS');
  const rootIdentity=await startupStep('WORKSPACE_PATH',async()=>{
    if(await realpath(entry.root)!==entry.root)throw invalid();
    const stat=await lstat(entry.root,{bigint:true});
    if(!stat.isDirectory())throw invalid();
    return stat;
  });
  const identity=Object.freeze({tenant,actor:owner});
  const grant:WorkspaceGrant=Object.freeze({owner,workspace:entry.workspace,root:entry.root});
  const targetEntry=parsed.data.handoff;
  if(targetEntry?.authorizeRateLimitFallback&&(backend!=='sqlite'||!targetEntry.onRateLimit)||targetEntry?.recordRateLimitConsent&&!targetEntry.onRateLimit||Boolean(targetEntry?.onRateLimit)!==Boolean(entry.codexFailureSignal)||
    targetEntry&&(!entry.handoffExitProof||entry.gitRollback||targetEntry.agentId==='local-acp'||
    targetEntry.executable===entry.executable&&JSON.stringify(targetEntry.args)===JSON.stringify(entry.args)))
    throw new LocalStartupFailure('CONFIG_FIELDS');
  let active=true;
  async function pin(profile:z.output<typeof localLaunch>&{id?:string;maxFollowupTurns?:number;gitRollback?:'exclusive-worktree';codexFailureSignal?:'air-v1'}){
    const agentIdentity=await startupStep('AGENT_PATH',async()=>{
      if(await realpath(profile.executable)!==profile.executable)throw invalid();
      const stat=await lstat(profile.executable,{bigint:true});
      if(!stat.isFile()||(stat.mode&0o022n)!==0n)throw invalid();
      accessSync(profile.executable,constants.X_OK);
      return stat;
    });
    // Transport is part of the registration revision. Earlier approvals
    // cannot carry over to a run with a different provider configuration.
    const files=profile.codexLaunch&&Object.freeze({adapter:Object.freeze(profile.codexLaunch.adapter),
      ...(profile.codexLaunch.native?{native:Object.freeze(profile.codexLaunch.native)}:{}),
      ...(profile.codexLaunch.transport?{transport:profile.codexLaunch.transport}:{})});
    if(files&&(profile.executable!==await realpath(process.execPath)||!codexLaunchCurrent(files,profile.args)))
      throw new LocalStartupFailure('AGENT_PATH');
    // The adapter file is part of the enrolment even for a single Node profile.
    const script=!files&&profile.executable===await realpath(process.execPath)&&
      profile.args[0]&&isAbsolute(profile.args[0])?profile.args[0]:undefined;
    const scriptPin=script&&await startupStep('AGENT_PATH',async()=>{
      if(await realpath(script)!==script)throw invalid();
      const stat=await lstat(script,{bigint:true});
      if(!stat.isFile()||(stat.mode&0o022n)!==0n)throw invalid();
      return stat;
    });
    const paths=profile.searchPath??[];
    const approvedPaths=await startupStep('AGENT_SEARCH',async()=>{
      if(new Set(paths).size!==paths.length)throw invalid();
      return Promise.all(paths.map(async path=>{
        if(await realpath(path)!==path)throw invalid();
        const stat=await lstat(path,{bigint:true});
        if(!stat.isDirectory()||(stat.mode&0o022n)!==0n)throw invalid();
        return {path,stat};
      }));
    });
    const agent:LocalAgent=Object.freeze({executable:profile.executable,args:Object.freeze([...profile.args]),cwd:entry.root,
      ...(files?{codexLaunch:files}:{}),searchPath:Object.freeze([...paths]),maxRunMinutes:profile.maxRunMinutes,maxFollowupTurns:profile.maxFollowupTurns,gitRollback:profile.gitRollback,
      ...(profile.codexFailureSignal?{codexFailureSignal:true as const}:{})});
    // A newly pinned script invalidates old approvals. Other launches keep their revision.
    const configurationRevision=createHash('sha256').update(JSON.stringify([
      'rundo/local-acp-enrollment/v1',tenant,owner,entry.workspace,entry.root,
      String(rootIdentity.dev),String(rootIdentity.ino),profile.executable,
      [agentIdentity.dev,agentIdentity.ino,agentIdentity.mode,agentIdentity.mtimeNs,agentIdentity.ctimeNs,agentIdentity.size].map(String),
      agent.args,agent.maxRunMinutes??localAcpRunMinutes.default,agent.gitRollback??null,
      approvedPaths.map(({path,stat})=>[path,String(stat.dev),String(stat.ino),String(stat.mode)]),
      ...(files?[files]:[]),
      ...(scriptPin?[['script/v1',...[scriptPin.dev,scriptPin.ino,scriptPin.mode,scriptPin.mtimeNs,scriptPin.ctimeNs,scriptPin.size].map(String)]]:[]),
      ...(profile.id?[['named-agent/v1',profile.id,profile.label]]:[]),
      ...(profile.codexFailureSignal?[profile.codexFailureSignal]:[]),
      ...(profile.maxFollowupTurns===undefined?[]:[{maxFollowupTurns:profile.maxFollowupTurns}]),
    ])).digest('hex');
    function adapterCurrent(){
      if(!active||(files&&!codexLaunchCurrent(files,agent.args)))return false;
      try{
        accessSync(agent.executable,constants.X_OK);
        if(script&&scriptPin){
          const stat=lstatSync(script,{bigint:true});
          if(!stat.isFile()||stat.ino!==scriptPin.ino||stat.dev!==scriptPin.dev||stat.mode!==scriptPin.mode||
            stat.mtimeNs!==scriptPin.mtimeNs||stat.ctimeNs!==scriptPin.ctimeNs||stat.size!==scriptPin.size)return false;
        }
        const executable=lstatSync(agent.executable,{bigint:true});
        return executable.isFile()&&
          // In-place executable edits also revoke this enrolment, not only replacing its inode.
          executable.dev===agentIdentity.dev&&executable.ino===agentIdentity.ino&&executable.mode===agentIdentity.mode&&
          executable.mtimeNs===agentIdentity.mtimeNs&&executable.ctimeNs===agentIdentity.ctimeNs&&executable.size===agentIdentity.size&&
          approvedPaths.every(({path,stat})=>{
            const dir=lstatSync(path,{bigint:true});
            return dir.isDirectory()&&dir.dev===stat.dev&&dir.ino===stat.ino&&dir.mode===stat.mode;
          });
      }catch{return false;}
    }

    function current(){
      if(!adapterCurrent())return false;
      try{
        const workspace=lstatSync(agent.cwd,{bigint:true});
        return workspace.isDirectory()&&workspace.dev===rootIdentity.dev&&workspace.ino===rootIdentity.ino;
      }catch{return false;}
    }
    return {agent,configurationRevision,current,adapterCurrent};
  }
  const {agent,configurationRevision,current,adapterCurrent}=await pin(entry);
  const registeredAgents:RegisteredAgent[]=[];
  for(const profile of additionalAgents??[]){
    const pinned=await pin(profile);
    const available=(who:Principal)=>who.tenant===tenant&&who.actor===owner&&current()&&pinned.current();
    const source:AcpOptionSource=Object.freeze({
      workspace:grant.workspace,configurationRevision:pinned.configurationRevision,agentLabel:profile.label,current:available,
      codex:isCodexPermissionBridge(pinned.agent.codexLaunch?.adapter),
      async inspect(who:Principal,signal:AbortSignal,forModel?:AcpSetting){
        if(available(who))return inspectEnrolledAcpOptions(pinned.agent,grant,signal,()=>available(who),forModel);
      },
    });
    registeredAgents.push(Object.freeze<RegisteredAgent>({
      id:profile.id,label:profile.label,source,
      bind:who=>available(who)?{agent:pinned.agent,grant,current:()=>available(who),configurationRevision:pinned.configurationRevision}:undefined,
      async check(who,signal){
        if(!available(who))return;
        const info=await inspectEnrolledAcpReadiness(pinned.agent,signal,()=>available(who));
        return !signal.aborted&&available(who)?{label:profile.label,...info}:undefined;
      },
    }));
  }
  const exclusiveWorkspaceReady=entry.gitRollback==='exclusive-worktree'?gitRollbackAvailability(entry.root):undefined;
  const handoffSource=entry.handoffExitProof?Object.freeze({workspace:entry.workspace,configurationRevision}):undefined;
  let handoffTarget:HandoffRuntimeRegistration|undefined;
  if(targetEntry){
    const pinned=await pin(targetEntry);
    // Both native children run with the same ambient host access. Do not present this as a sandbox.
    const target:EnrolledHandoffTarget=Object.freeze({agent:pinned.agent,grant,driverId:'local-acp-handoff',
      agentId:targetEntry.agentId,revision:pinned.configurationRevision,enforcedAccess:'unrestricted',
      current:pinned.current});
    const sameScope=(scope:{tenant:string;owner:string;workspace:string})=>scope.tenant===tenant&&
      scope.owner===owner&&scope.workspace===grant.workspace;
    handoffTarget=Object.freeze<HandoffRuntimeRegistration>({driverId:target.driverId,dispatchApproved:true,
      lookupTarget:(scope,id)=>sameScope(scope)&&id===target.agentId&&pinned.current()?target:undefined,
      manual:Object.freeze({...(targetEntry.onRateLimit?{rateLimitTarget:target.agentId}:{}),
        ...(targetEntry.authorizeRateLimitFallback?{authorizeRateLimitFallback:true as const}:{}),
        ...(targetEntry.recordRateLimitConsent?{recordRateLimitConsent:true as const}:{}),
        ...(targetEntry.onRepeatedFailure?{repeatedFailureTarget:target.agentId}:{}),targets:[Object.freeze({id:target.agentId,label:targetEntry.label??target.agentId})],
        source:(scope,version)=>sameScope(scope)&&version===configurationRevision&&current()?
          {agentId:'local-acp',access:'unrestricted' as const}:undefined})});
  }
  const ownerToken=await startupStep('TOKEN_INVALID',async()=>{
    try{await lstat(join(directory,'local.token'));}catch(error){
      if(errorCode(error)==='ENOENT')throw new LocalStartupFailure('TOKEN_MISSING');
      throw error;
    }
    return readLocalToken(directory);
  });
  // Neither HTTP input nor tool output can change the executable, arguments or workspace.
  function localExecutionAvailable(who:Principal){
    return who.tenant===tenant&&who.actor===owner&&current();
  }
  async function bind(who:Principal){
    return localExecutionAvailable(who)?{agent,grant,current,configurationRevision}:undefined;
  }
  async function agentReadiness(who:Principal,signal:AbortSignal){
    const profile=await bind(who);
    if(!profile)return;
    const result=await inspectEnrolledAcpReadiness(profile.agent,signal,profile.current);
    if(signal.aborted||!profile.current())return;
    return {label:entry.label??'本机已登记的 Agent',...result};
  }
  const acpOptionSource=Object.freeze({workspace:grant.workspace,configurationRevision,agentLabel:entry.label??'本机已登记的 Agent',
    current:localExecutionAvailable,adapterCurrent,codex:isCodexPermissionBridge(agent.codexLaunch?.adapter),async inspect(who:Principal,signal:AbortSignal,forModel?:AcpSetting){
      if(!localExecutionAvailable(who))return;
      return inspectEnrolledAcpOptions(agent,grant,signal,()=>localExecutionAvailable(who),forModel);
    }});
  async function reconcileResult(_request:unknown,evidence:{stopReason:string;evidence?:Readonly<{backgroundClear:true;assistantTextSeen:boolean}>}):Promise<Exclude<RemoteStatus,{state:'running'}>|undefined>{
    if(!current())return undefined;
    // Cancellation additionally requires an independently delivered cancel request for this exact session.
    if(evidence.stopReason==='cancelled')return {state:'cancelled'};
    if(!evidence.evidence?.backgroundClear)return undefined;
    if(evidence.stopReason==='end_turn'&&evidence.evidence.assistantTextSeen)
      return {state:'succeeded',summary:'已收到已登记 Agent 的完整前台输出，并确认没有后台工作。'};
    if(['error','refusal','max_tokens','max_turn_requests'].includes(evidence.stopReason))
      return {state:'failed',summary:'已登记 Agent 确认未能完成本轮任务。'};
  }
  const rollback=exclusiveWorkspaceReady?(who:Principal,id:string,confirmation?:string)=>{
    if(!localExecutionAvailable(who))throw invalid();
    return reviewAutomaticGitRollback(grant.root,id,confirmation);
  }:undefined;
  return Object.freeze({directory,owner:identity,port,registeredAgents:Object.freeze(registeredAgents),modelChat:parsed.data.modelChat,privateSlackRuleWorkspace,dingtalk:parsed.data.dingtalk,slack:parsed.data.slack,feishu:parsed.data.feishu,telegram:parsed.data.telegram,workspace:grant.workspace,acpOptionSource,selectedEnrollment:Object.freeze({workspace:grant.workspace,configurationRevision}),ownerToken,bind,agentReadiness,localExecutionAvailable,reconcileResult,exclusiveWorkspaceReady,rollback,handoffSource,handoffTarget,
    memoryWorkspace:parsed.data.memories===true?grant.workspace:undefined,
    readArtifact:parsed.data.artifacts===true?runtimeArtifactReader(grant.root,current):undefined,
    allowRead:parsed.data.readApproval===true,orchestration:parsed.data.orchestration===true,deviceTunnel:parsed.data.deviceTunnel===true,close(){active=false;}});
}
