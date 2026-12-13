import {createHash} from 'node:crypto';
import {localStartReservations,mayCloseUnsentStart} from '@rundo/core';
import {AcpLocalAgentDriver,type LocalAgent,type WorkspaceGrant,type Authorization} from '@rundo/agent-drivers/node';
import type {SessionMcpBinding} from '../session/mcp.ts';
import type {ExecutionRepository,Task} from '@rundo/db';
import type {AcpPreparation,AcpRefusal} from '@rundo/protocol/execution';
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
  namedEnrollment?(who:Principal,id:string):AcpEnrollment|undefined;
  privateLane?:Readonly<{id:string;begin:(who:Principal,id:string,actual:AcpEnrollment)=>boolean;
    consume:(who:Principal,id:string,approvalId:string,digest:string,actual:AcpEnrollment)=>boolean}>;
  mayStartSelected?(who:Principal):Promise<boolean>;
  bind(who:Readonly<Principal>,task:Readonly<Task>):Promise<LocalBinding|undefined>;
  onText:NodeDriverOptions['text'];
  onTruncation?:NodeDriverOptions['truncated'];
  onTool?:NodeDriverOptions['tool'];
  onUsage?:NodeDriverOptions['usage'];
  requiredSessionMcp?:(who:Principal,taskId:string,stillGranted:()=>boolean)=>Readonly<{binding:SessionMcpBinding|undefined}>|undefined;
  followups?:NodeDriverOptions['followups'];
  reviewReadPermission?:NodeDriverOptions['reviewReadPermission'];
  reviewCommand?:NodeDriverOptions['reviewCommand'];
  reconcileResult?:NodeDriverOptions['reconcileResult'];
  finalReceipt?:NodeDriverOptions['finalReceipt'];
  retirementReceipt?:NodeDriverOptions['retirementReceipt'];
  exclusiveWorkspaceReady?:NodeDriverOptions['exclusiveWorkspaceReady'];
}>;

export function createLocalAcpWorker(store:ExecutionRepository&Partial<SelectionStore>&{
  privateRulePin?(who:Principal,id:string):AcpEnrollment|null|undefined;
  beginForEnrollment?(who:Principal,id:string,enrollment:AcpEnrollment):boolean|Promise<boolean>;
  consumeLocalPrompt?(who:Principal,id:string,approvalId:string,digest:string,actual:AcpEnrollment):boolean|Promise<boolean>;
  refuseLocalPrompt?(who:Principal,id:string,approvalId:string,digest:string,reason?:AcpRefusal):boolean|Promise<boolean>;
  consumeRulePrompt?(who:Principal,id:string,approvalId:string,digest:string,actual:AcpEnrollment):boolean;
  failUnsentAcpLogin?(who:Principal,id:string,approvalId:string,digest:string,claimId:string|null):boolean|Promise<boolean>;
},driverId:string,hooks:Hooks,clock:()=>number=Date.now){
  const selected=selectedAcpStarts(store,hooks.selectedEnrollment,clock,hooks.mayStartSelected??(async()=>true));
  const starting=localStartReservations();
  const key=(who:Principal,id:string)=>JSON.stringify([who.tenant,who.actor,id]);
  const enrollmentFor=(who:Principal,id:string)=>hooks.namedEnrollment?.(who,id)??selected.enrollment;
  const driver=new AcpLocalAgentDriver({
    reserved(run,actor){if(actor)starting.reserved(key(actor,run.runId));},
    exclusiveWorkspaceReady:hooks.exclusiveWorkspaceReady,
    async resolve(request,actor){
      if(!actor)return;
      const task=await store.get(actor,request.runId);
      const privateTask=Boolean(task&&hooks.privateLane&&task.driverId===hooks.privateLane.id);
      if(!task||task.tenant!==actor.tenant||task.actor!==actor.actor||(!privateTask&&task.driverId!==driverId)||
        task.state!=='submitting'||task.approval?.state!=='approved'||
        task.text!==request.prompt||request.idempotencyKey!==task.id+':start')return;
      const approval={...task.approval};
      const refuse=async(reason?:AcpRefusal)=>!privateTask&&selected.enrollment&&driverId==='local-acp'&&
        await store.refuseLocalPrompt?.(actor,task.id,approval.id,approval.actionDigest,reason)?{refused:true as const}:undefined;
      if(task.cancelPending!==0)return refuse();
      const binding=await hooks.bind(actor,Object.freeze({...task,approval:Object.freeze({...approval})}));
      if(!binding)return refuse();
      if(binding.grant.owner!==actor.actor||binding.agent.cwd!==binding.grant.root)return;
      // Resolving a registered workspace is asynchronous, so re-read approval before any launch.
      const live=await store.get(actor,request.runId);
      if(!live||live.tenant!==actor.tenant||live.actor!==actor.actor||live.state!=='submitting'||
        live.driverId!==task.driverId||live.text!==request.prompt||live.approval?.state!=='approved'||
        live.approval.id!==approval.id||live.approval.actionDigest!==approval.actionDigest)return;
      if(live.cancelPending!==0)return refuse();
      const {agent,grant,current}=binding;
      const pin=store.privateRulePin?.(actor,task.id);
      if((privateTask&&!pin)||pin===null||pin&&(pin.workspace!==grant.workspace||pin.configurationRevision!==binding.configurationRevision))return;
      const digest=createHash('sha256').update(request.prompt).digest('hex');
      const stillGranted=()=>current({owner:actor.actor,workspace:grant.workspace,taskId:task.id,
        key:request.idempotencyKey,digest});
      const selection=privateTask?undefined:await selected.binding(actor,live,binding.configurationRevision,grant.workspace);
      const physical=!selection&&!privateTask&&driverId==='local-acp'&&selected.enrollment&&store.consumeLocalPrompt?
        enrollmentFor(actor,task.id):undefined;
      if(physical&&(binding.configurationRevision!==physical.configurationRevision||grant.workspace!==physical.workspace))return;
      const required=privateTask?undefined:hooks.requiredSessionMcp?.(actor,task.id,stillGranted);
      if(required&&!required.binding)return refuse('session-tools');
      const sessionMcp=required?.binding;
      let refused=false,toolsMissing=false;
      const spend=physical?()=>{
        const admitted=store.consumeLocalPrompt!(actor,task.id,approval.id,approval.actionDigest,physical);
        const observed=(ok:boolean)=>{refused=!ok;return ok;};
        return typeof admitted==='boolean'?observed(admitted):admitted.then(observed);
      }:pin&&!selection?()=>privateTask?hooks.privateLane!.consume(actor,task.id,approval.id,approval.actionDigest,pin):
        store.consumeRulePrompt?.(actor,task.id,approval.id,approval.actionDigest,pin)===true:undefined;
      // Discovery during session/new is required only for a non-leaf orchestrator.
      // Never send the approved prompt just to see whether a peer will discover tools.
      const consumeFirstPrompt=sessionMcp?()=>{
        if(!sessionMcp.ready()){toolsMissing=true;return false;}
        return spend?spend():true;
      }:spend;
      // Only the owner's atomic unspent check proves a prompt never left.
      // A session may fail to open while the registration is perfectly valid.
      const recordRefusal=physical?(step:AcpPreparation)=>{
        const reason=toolsMissing?'session-tools':refused||!stillGranted()?undefined:step;
        return store.refuseLocalPrompt?.(actor,task.id,approval.id,approval.actionDigest,reason)??false;
      }:undefined;
      const recordLoginRequired=!privateTask&&store.failUnsentAcpLogin&&driverId==='local-acp'?async()=>
        stillGranted()&&await store.failUnsentAcpLogin!(actor,task.id,approval.id,approval.actionDigest,selection?.claimId??null):undefined;
      return {...selection,consumeFirstPrompt,recordRefusal,recordLoginRequired,agent,grant,sessionMcp,authorize:admission=>admission.owner===actor.actor&&admission.workspace===grant.workspace&&
        admission.taskId===task.id&&admission.key===request.idempotencyKey&&admission.digest===digest&&current(admission)};
    },
    text:hooks.onText,truncated:hooks.onTruncation,
    usage:hooks.onUsage,
    tool:hooks.onTool,
    followups:hooks.followups,
    reviewReadPermission:hooks.reviewReadPermission,
    reviewCommand:hooks.reviewCommand,
    reconcileResult:hooks.reconcileResult,
    finalReceipt:hooks.finalReceipt,retirementReceipt:hooks.retirementReceipt,
  });
  const ordinary=new ExecutionWorker(store,driver,driverId,undefined,store.beginForEnrollment&&hooks.selectedEnrollment?
    (who,id)=>store.beginForEnrollment!(who,id,enrollmentFor(who,id)!):undefined,
    async(who,task,event)=>{
      const gate=task.approval;
      if(!selected.enrollment||!store.refuseLocalPrompt||task.driverId!=='local-acp'||task.state!=='submitting'||
        task.externalId!==null||gate?.state!=='approved'||
        !mayCloseUnsentStart(event,task.cancelPending!==0,gate.expiresAt,clock()))return false;
      // Resolution can fail before a driver obtained a binding. Recovery of
      // an abandoned start must also fence any late writer in the same CAS.
      const closed=await store.refuseLocalPrompt(who,task.id,gate.id,gate.actionDigest,event==='probe'?'expired':'connection');
      if(closed)driver.confirmedUnsent(who,task.id);
      return closed;
    });
  // One driver and one live-handle map: an opted-in private source must not double execution capacity.
  const lane=hooks.privateLane,enrollment=hooks.selectedEnrollment;
  const privateWorker=lane&&enrollment?new ExecutionWorker(store,driver,lane.id,undefined,(who,id)=>lane.begin(who,id,enrollment)):undefined;
  const worker={async tick(who:Principal,id:string){
    if(privateWorker&&(await store.get(who,id))?.driverId===lane?.id)return privateWorker.tick(who,id);
    if(selected.enrollment&&await selected.handle(who,await store.get(who,id),driver,()=>driver.acceptsNewRun,enrollmentFor(who,id)))return store.get(who,id);
    return ordinary.tick(who,id);
  },cancel:(who:Principal,id:string)=>ordinary.cancel(who,id)};
  return Object.freeze({worker,acceptsNewRun:()=>driver.acceptsNewRun&&starting.available(),localHandles:()=>driver.localHandles(),
    preview:driver.preview.bind(driver),phase:driver.phase.bind(driver),
    pending:(who:Principal,id:string)=>starting.has(key(who,id)),
    dispatch:(who:Principal,id:string,onFault:()=>void)=>starting.run(key(who,id),()=>worker.tick(who,id),onFault),
    async close(){selected.close();await Promise.all([starting.drain(),driver.close()]);}});

}
