import {createHash} from 'node:crypto';
import {AcpLocalAgentDriver,type LocalAgent,type WorkspaceGrant,type Authorization,type AcpSessionMcpBinding} from '@rundo/agent-drivers/node';
import type {ExecutionRepository,Task} from '@rundo/db';
import type {Principal} from '@rundo/protocol';
import type {AcpEnrollment} from '@rundo/db';
import {selectedAcpStarts,type SelectionStore} from './selected-acp-start.ts';
import {ExecutionWorker} from './execution-worker.ts';

type LocalBinding=Readonly<{configurationRevision?:string;agent:LocalAgent;grant:WorkspaceGrant;
  // Only a trusted configuration and an active workspace grant may authorize this.
  current:Authorization}>;
type NodeDriverOptions=ConstructorParameters<typeof AcpLocalAgentDriver>[0];
type Hooks=Readonly<{
  selectedEnrollment?:AcpEnrollment;
  privateLane?:Readonly<{id:string;begin:(who:Principal,id:string,actual:AcpEnrollment)=>boolean;
    consume:(who:Principal,id:string,approvalId:string,digest:string,actual:AcpEnrollment)=>boolean}>;
  mayStartSelected?(who:Principal):Promise<boolean>;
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

export function createLocalAcpWorker(store:ExecutionRepository&Partial<SelectionStore>&{
  privateRulePin?(who:Principal,id:string):AcpEnrollment|null|undefined;
  beginForEnrollment?(who:Principal,id:string,enrollment:AcpEnrollment):boolean;
  consumeRulePrompt?(who:Principal,id:string,approvalId:string,digest:string,actual:AcpEnrollment):boolean;
  failUnsentAcpLogin?(who:Principal,id:string,approvalId:string,digest:string,claimId:string|null):boolean|Promise<boolean>;
},driverId:string,hooks:Hooks,clock:()=>number=Date.now){
  const selected=selectedAcpStarts(store,hooks.selectedEnrollment,clock,hooks.mayStartSelected??(async()=>true));
  const driver=new AcpLocalAgentDriver({
    exclusiveWorkspaceReady:hooks.exclusiveWorkspaceReady,
    async resolve(request,actor){
      if(!actor)return;
      const task=await store.get(actor,request.runId);
      const privateTask=Boolean(task&&hooks.privateLane&&task.driverId===hooks.privateLane.id);
      if(!task||task.tenant!==actor.tenant||task.actor!==actor.actor||(!privateTask&&task.driverId!==driverId)||
        task.state!=='submitting'||task.cancelPending!==0||task.approval?.state!=='approved'||
        task.text!==request.prompt||request.idempotencyKey!==task.id+':start')return;
      const approval={...task.approval};
      const binding=await hooks.bind(actor,Object.freeze({...task,approval:Object.freeze({...approval})}));
      if(!binding||binding.grant.owner!==actor.actor||binding.agent.cwd!==binding.grant.root)return;
      // Resolving a registered workspace is asynchronous, so re-read approval before any launch.
      const live=await store.get(actor,request.runId);
      if(!live||live.tenant!==actor.tenant||live.actor!==actor.actor||live.state!=='submitting'||live.cancelPending!==0||
        live.driverId!==task.driverId||live.text!==request.prompt||live.approval?.state!=='approved'||
        live.approval.id!==approval.id||live.approval.actionDigest!==approval.actionDigest)return;
      const {agent,grant,current}=binding;
      const pin=store.privateRulePin?.(actor,task.id);
      if((privateTask&&!pin)||pin===null||pin&&(pin.workspace!==grant.workspace||pin.configurationRevision!==binding.configurationRevision))return;
      const consumeFirstPrompt=pin?()=>privateTask?hooks.privateLane!.consume(actor,task.id,approval.id,approval.actionDigest,pin):
        store.consumeRulePrompt?.(actor,task.id,approval.id,approval.actionDigest,pin)===true:undefined;
      const digest=createHash('sha256').update(request.prompt).digest('hex');
      const stillGranted=()=>current({owner:actor.actor,workspace:grant.workspace,taskId:task.id,
        key:request.idempotencyKey,digest});
      const selection=privateTask?undefined:await selected.binding(actor,live,binding.configurationRevision,grant.workspace);
      const recordLoginRequired=!privateTask&&store.failUnsentAcpLogin&&driverId==='local-acp'?async()=>
        stillGranted()&&await store.failUnsentAcpLogin!(actor,task.id,approval.id,approval.actionDigest,selection?.claimId??null):undefined;
      return {...selection,consumeFirstPrompt,recordLoginRequired,agent,grant,sessionMcp:privateTask?undefined:hooks.bindSessionMcp?.(actor,task.id,stillGranted),authorize:admission=>admission.owner===actor.actor&&admission.workspace===grant.workspace&&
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
  const ordinary=new ExecutionWorker(store,driver,driverId,undefined,store.beginForEnrollment&&hooks.selectedEnrollment?
    (who,id)=>store.beginForEnrollment!(who,id,hooks.selectedEnrollment!):undefined);
  // One driver and one live-handle map: an opted-in private source must not double execution capacity.
  const lane=hooks.privateLane,enrollment=hooks.selectedEnrollment;
  const privateWorker=lane&&enrollment?new ExecutionWorker(store,driver,lane.id,undefined,(who,id)=>lane.begin(who,id,enrollment)):undefined;
  const worker={async tick(who:Principal,id:string){
    if(privateWorker&&(await store.get(who,id))?.driverId===lane?.id)return privateWorker.tick(who,id);
    if(selected.enrollment&&await selected.handle(who,await store.get(who,id),driver,()=>driver.acceptsNewRun))return store.get(who,id);
    return ordinary.tick(who,id);
  },cancel:(who:Principal,id:string)=>ordinary.cancel(who,id)};
  return Object.freeze({worker,acceptsNewRun:()=>driver.acceptsNewRun,localHandles:()=>driver.localHandles(),
    close(){selected.close();return driver.close();}});

}
