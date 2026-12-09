import {createHash} from 'node:crypto';
import {accessSync,constants,lstatSync} from 'node:fs';
import {lstat,realpath} from 'node:fs/promises';
import {delimiter,isAbsolute,parse} from 'node:path';
import {z} from 'zod';
import {readLocalToken} from '@rundo/protocol/local-token';
import {inspectEnrolledAcpReadiness,localAcpRunMinutes,type LocalAgent,type WorkspaceGrant} from '@rundo/agent-drivers/node';
import {gitRollbackAvailability,reviewAutomaticGitRollback} from '@rundo/agent-drivers/node/git-rollback';
import type {Principal,RemoteStatus} from '@rundo/protocol';
import {RuntimeFeishuRegistration,RuntimeTelegramRegistration} from '../gateway/channel-intake.ts';
import {RuntimeSlackRegistration} from '../gateway/slack.ts';
import {runtimeArtifactReader} from './artifact-reader.ts';

const invalid=()=>Error('本机生产运行端配置无效');
const control=/[\x00-\x1f\x7f]/;
const localPath=z.string().max(4096).refine(x=>isAbsolute(x)&&!control.test(x)&&parse(x).root!==x);
const identifier=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);
const definitions=z.strictObject({
  directory:localPath,owner:identifier,tenant:identifier,port:z.number().int().min(0).max(65_535),readApproval:z.boolean().optional(),orchestration:z.boolean().optional(),deviceTunnel:z.boolean().optional(),artifacts:z.boolean().optional(),memories:z.boolean().optional(),
  slack:RuntimeSlackRegistration.optional(),feishu:RuntimeFeishuRegistration.optional(),telegram:RuntimeTelegramRegistration.optional(),
  agent:z.strictObject({label:z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9 ._()-]{0,47}$/).optional(),workspace:identifier,root:localPath,executable:localPath,
    gitRollback:z.literal('exclusive-worktree').optional(),handoffExitProof:z.boolean().optional(),
    args:z.array(z.string().max(1024).refine(x=>!control.test(x))).max(24),
    maxRunMinutes:z.number().int().min(localAcpRunMinutes.min).max(localAcpRunMinutes.max).optional(),
    searchPath:z.array(localPath.refine(path=>!path.includes(delimiter))).max(8).optional()}),
});
export type LocalRuntimeConfig=z.input<typeof definitions>;

export async function enrollLocalRuntime(config:unknown){
  const parsed=definitions.safeParse(config);
  if(!parsed.success||process.getuid===undefined)throw invalid();
  if(parsed.data.agent.handoffExitProof===true&&!['linux','darwin'].includes(process.platform))throw invalid();
  const {directory,owner,tenant,port,agent:entry}=parsed.data;
  if(await realpath(entry.root)!==entry.root||await realpath(entry.executable)!==entry.executable)throw invalid();
  const [rootIdentity,agentIdentity]=await Promise.all([
    lstat(entry.root,{bigint:true}),lstat(entry.executable,{bigint:true}),
  ]);
  if(!rootIdentity.isDirectory()||!agentIdentity.isFile()||(agentIdentity.mode&0o022n)!==0n)throw invalid();
  const paths=entry.searchPath??[];
  if(new Set(paths).size!==paths.length)throw invalid();
  const approvedPaths=await Promise.all(paths.map(async path=>{
    if(await realpath(path)!==path)throw invalid();
    const stat=await lstat(path,{bigint:true});
    if(!stat.isDirectory()||(stat.mode&0o022n)!==0n)throw invalid();
    return {path,stat};
  }));
  const identity=Object.freeze({tenant,actor:owner});
  const agent:LocalAgent=Object.freeze({executable:entry.executable,args:Object.freeze([...entry.args]),cwd:entry.root,
    searchPath:Object.freeze([...paths]),maxRunMinutes:entry.maxRunMinutes,gitRollback:entry.gitRollback});
  const exclusiveWorkspaceReady=entry.gitRollback==='exclusive-worktree'?gitRollbackAvailability(entry.root):undefined;
  const grant:WorkspaceGrant=Object.freeze({owner,workspace:entry.workspace,root:entry.root});
  // Fingerprint the actual, pinned enrollment. This is local bookkeeping, not
  // evidence that ACP enforces a filesystem sandbox. Do not expose it in Web/IM.
  const handoffSource=entry.handoffExitProof===true?Object.freeze({workspace:entry.workspace,
    configurationRevision:createHash('sha256').update(JSON.stringify([
      'rundo/local-acp-enrollment/v1',tenant,owner,entry.workspace,entry.root,
      String(rootIdentity.dev),String(rootIdentity.ino),entry.executable,
      [agentIdentity.dev,agentIdentity.ino,agentIdentity.mode,agentIdentity.mtimeNs,agentIdentity.ctimeNs,agentIdentity.size].map(String),
      agent.args,agent.maxRunMinutes??localAcpRunMinutes.default,agent.gitRollback??null,
      approvedPaths.map(({path,stat})=>[path,String(stat.dev),String(stat.ino),String(stat.mode)]),
    ])).digest('hex'),
  }):undefined;
  const ownerToken=await readLocalToken(directory);
  let active=true;
  function current(){
    if(!active)return false;
    try{
      accessSync(agent.executable,constants.X_OK);
      const workspace=lstatSync(agent.cwd,{bigint:true}),executable=lstatSync(agent.executable,{bigint:true});
      return workspace.isDirectory()&&executable.isFile()&&workspace.dev===rootIdentity.dev&&workspace.ino===rootIdentity.ino&&
        // In-place executable edits also revoke this enrolment, not only replacing its inode.
        executable.dev===agentIdentity.dev&&executable.ino===agentIdentity.ino&&executable.mode===agentIdentity.mode&&
        executable.mtimeNs===agentIdentity.mtimeNs&&executable.ctimeNs===agentIdentity.ctimeNs&&executable.size===agentIdentity.size&&
        approvedPaths.every(({path,stat})=>{
          const dir=lstatSync(path,{bigint:true});
          return dir.isDirectory()&&dir.dev===stat.dev&&dir.ino===stat.ino&&dir.mode===stat.mode;
        });
    }catch{return false;}
  }
  // Neither HTTP input nor tool output can change the executable, arguments or workspace.
  function localExecutionAvailable(who:Principal){
    return who.tenant===tenant&&who.actor===owner&&current();
  }
  async function bind(who:Principal){
    return localExecutionAvailable(who)?{agent,grant,current}:undefined;
  }
  async function agentReadiness(who:Principal,signal:AbortSignal){
    const profile=await bind(who);
    if(!profile)return;
    const result=await inspectEnrolledAcpReadiness(profile.agent,signal,profile.current);
    if(signal.aborted||!profile.current())return;
    return {label:entry.label??'本机已登记的 Agent',...result};
  }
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
  return Object.freeze({directory,owner:identity,port,slack:parsed.data.slack,feishu:parsed.data.feishu,telegram:parsed.data.telegram,workspace:grant.workspace,ownerToken,bind,agentReadiness,localExecutionAvailable,reconcileResult,exclusiveWorkspaceReady,rollback,handoffSource,
    memoryWorkspace:parsed.data.memories===true?grant.workspace:undefined,
    readArtifact:parsed.data.artifacts===true?runtimeArtifactReader(grant.root,current):undefined,
    allowRead:parsed.data.readApproval===true,orchestration:parsed.data.orchestration===true,deviceTunnel:parsed.data.deviceTunnel===true,close(){active=false;}});
}
