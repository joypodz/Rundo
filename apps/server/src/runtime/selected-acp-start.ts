import type {AcpEnrollment,AcpStartClaim,Task} from '@rundo/db';
import type {AcpSelectionV1} from '@rundo/protocol/acp-selection';
import type {Principal} from '@rundo/protocol';
import type {Driver} from '@rundo/agent-drivers';

type Result<T>=T|Promise<T>;
type SelectionStore=Readonly<{
  acpSelectionForReview(who:Principal,id:string):Result<AcpSelectionV1|undefined>;
  beginSelectedAcp(who:Principal,id:string,enrollment:AcpEnrollment):Result<AcpStartClaim|undefined>;
  selectedAcpAdmission(who:Principal,id:string,claimId:string,enrollment:AcpEnrollment,consumePrompt:boolean):Result<boolean>;
  failUnsentSelectedAcp(who:Principal,id:string,claimId:string):Result<boolean>;
  attachSelectedAcp(who:Principal,id:string,claimId:string,externalId:string):Result<boolean>;
}>;
const key=(who:Principal,id:string)=>JSON.stringify([who.tenant,who.actor,id]);
type Attempt=Readonly<{claim:AcpStartClaim;enrollment:AcpEnrollment}>;
export type {SelectionStore};

/** A pinned attempt shares the ordinary driver's capacity and live-handle map, but never
 * uses its default start/attach path. Do not rebuild an in-memory ticket after a restart. */
export function selectedAcpStarts(store:Partial<SelectionStore>,profile:AcpEnrollment|undefined,
  clock:()=>number,mayStart:(who:Principal)=>Promise<boolean>){
  const enrollment=profile&&Object.freeze({...profile});
  if(enrollment&&(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(enrollment.workspace)||
    !/^[a-f0-9]{64}$/.test(enrollment.configurationRevision)||!store.acpSelectionForReview||!store.beginSelectedAcp||
    !store.selectedAcpAdmission||!store.failUnsentSelectedAcp||!store.attachSelectedAcp))throw Error('未登记模型选择执行器');
  let closed=false;
  const starting=new Map<string,Attempt>();
  async function handle(who:Principal,task:Task|undefined,driver:Driver,available:()=>boolean,target=enrollment){
    if(!target||!task||task.driverId!=='local-acp'||task.tenant!==who.tenant||task.actor!==who.actor||
      task.state!=='queued'||task.approval?.state!=='approved'||task.cancelPending!==0)return false;
    if(!await store.acpSelectionForReview!(who,task.id))return false;
    if(closed||!available()||!await mayStart(who))return true;
    const claim=await store.beginSelectedAcp!(who,task.id,target);
    if(!claim)return true;
    if(closed||!available()){await store.failUnsentSelectedAcp!(who,task.id,claim.claimId);return true;}
    const id=task.id,k=key(who,id);
    starting.set(k,Object.freeze({claim,enrollment:target}));
    try{
      const {externalId}=await driver.start({runId:id,idempotencyKey:id+':start',prompt:task.text},who);
      await store.attachSelectedAcp!(who,id,claim.claimId,externalId);
    }catch{
      // A refused setting before prompt admission is known not to have sent the task.
      // After admission the same error is ambiguous: leave it parked, never retry.
      await store.failUnsentSelectedAcp!(who,id,claim.claimId);
    }
    finally{starting.delete(k);}
    return true;
  }
  async function binding(who:Principal,task:Task,actualRevision:string|undefined,actualWorkspace:string){
    const entry=starting.get(key(who,task.id));
    if(!entry){
      // If a future caller invokes the underlying driver directly, it still cannot
      // reinterpret a persisted explicit selection as a grant to run the default.
      if(await store.acpSelectionForReview?.(who,task.id))throw Error('模型启动票据缺失');
      return;
    }
    const {claim,enrollment:enrolled}=entry;
    if(enrolled.configurationRevision!==actualRevision||enrolled.workspace!==actualWorkspace||
      task.approval?.id!==claim.approvalId||task.approval.actionDigest!==claim.actionDigest)throw Error('模型启动登记已变更');
    const current=()=>!closed&&clock()<claim.expiresAt;
    const check=async(signal:AbortSignal,consume:boolean)=>{
      if(signal.aborted||!current()||!await mayStart(who))return false;
      if(!await store.selectedAcpAdmission!(who,task.id,claim.claimId,enrolled,consume))return false;
      return !signal.aborted&&current()&&await mayStart(who)&&!signal.aborted&&current();
    };
    return {claimId:claim.claimId,commitLaunch:(signal:AbortSignal)=>check(signal,false),
      selected:{selection:claim.selection,canPrompt:current,consumePrompt:(signal:AbortSignal)=>check(signal,true)}};
  }
  return {handle,binding,enrollment,close(){closed=true;}};
}
