import {createHash} from 'node:crypto';
import {AcpLocalAgentDriver,type LocalAgent,type WorkspaceGrant,type Authorization,type AcpSessionMcpBinding} from '@rundo/agent-drivers/node';
import type {ExecutionRepository,Task} from '@rundo/db';
import type {Principal} from '@rundo/protocol';
import {ExecutionWorker} from './execution-worker.ts';

type LocalBinding=Readonly<{agent:LocalAgent;grant:WorkspaceGrant;
  // Only a trusted configuration and an active workspace grant may authorize this.
  current:Authorization}>;
type NodeDriverOptions=ConstructorParameters<typeof AcpLocalAgentDriver>[0];
type Hooks=Readonly<{
  bind(who:Readonly<Principal>,task:Readonly<Task>):Promise<LocalBinding|undefined>;
  onText:NodeDriverOptions['text'];
  onTool?:NodeDriverOptions['tool'];
  onUsage?:NodeDriverOptions['usage'];
  bindSessionMcp?:(who:Principal,taskId:string,stillGranted:()=>boolean)=>AcpSessionMcpBinding|undefined;
  followups?:NodeDriverOptions['followups'];
  reviewReadPermission?:NodeDriverOptions['reviewReadPermission'];
  reconcileResult?:NodeDriverOptions['reconcileResult'];
  finalReceipt?:NodeDriverOptions['finalReceipt'];
  retirementReceipt?:NodeDriverOptions['retirementReceipt'];
  exclusiveWorkspaceReady?:NodeDriverOptions['exclusiveWorkspaceReady'];
}>;

export function createLocalAcpWorker(store:ExecutionRepository,driverId:string,hooks:Hooks){
  const driver=new AcpLocalAgentDriver({
    exclusiveWorkspaceReady:hooks.exclusiveWorkspaceReady,
    async resolve(request,actor){
      if(!actor)return;
      const task=await store.get(actor,request.runId);
      if(!task||task.tenant!==actor.tenant||task.actor!==actor.actor||task.driverId!==driverId||
        task.state!=='submitting'||task.cancelPending!==0||task.approval?.state!=='approved'||
        task.text!==request.prompt||request.idempotencyKey!==task.id+':start')return;
      const approval={...task.approval};
      const binding=await hooks.bind(actor,Object.freeze({...task,approval:Object.freeze({...approval})}));
      if(!binding||binding.grant.owner!==actor.actor||binding.agent.cwd!==binding.grant.root)return;
      // Resolving a registered workspace is asynchronous, so re-read approval before any launch.
      const live=await store.get(actor,request.runId);
      if(!live||live.tenant!==actor.tenant||live.actor!==actor.actor||live.state!=='submitting'||live.cancelPending!==0||
        live.driverId!==driverId||live.text!==request.prompt||live.approval?.state!=='approved'||
        live.approval.id!==approval.id||live.approval.actionDigest!==approval.actionDigest)return;
      const {agent,grant,current}=binding;
      const digest=createHash('sha256').update(request.prompt).digest('hex');
      const stillGranted=()=>current({owner:actor.actor,workspace:grant.workspace,taskId:task.id,
        key:request.idempotencyKey,digest});
      return {agent,grant,sessionMcp:hooks.bindSessionMcp?.(actor,task.id,stillGranted),authorize:admission=>admission.owner===actor.actor&&admission.workspace===grant.workspace&&
        admission.taskId===task.id&&admission.key===request.idempotencyKey&&admission.digest===digest&&current(admission)};
    },
    text:hooks.onText,
    usage:hooks.onUsage,
    tool:hooks.onTool,
    followups:hooks.followups,
    reviewReadPermission:hooks.reviewReadPermission,
    reconcileResult:hooks.reconcileResult,
    finalReceipt:hooks.finalReceipt,retirementReceipt:hooks.retirementReceipt,
  });
  const worker=new ExecutionWorker(store,driver,driverId);
  return Object.freeze({worker,acceptsNewRun:()=>driver.acceptsNewRun,localHandles:()=>driver.localHandles(),close:()=>driver.close()});
}
