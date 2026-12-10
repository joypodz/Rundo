import {randomUUID} from 'node:crypto';
import {handoffSession,prepareSessionHandoff,providerCooldownMs,type HandoffAccess,type HandoffRequest,type HandoffScope,type HandoffPlan} from '@rundo/core';
import type {Principal} from '@rundo/protocol';
import type {Task} from '@rundo/db';
import type {SqliteRuntimeLedger} from '@rundo/db/runtime-ledger';
import type {EnrolledHandoffTarget,HandoffRuntimeRegistration} from '../runtime/handoff-acp-worker.ts';

type Methods=Pick<SqliteRuntimeLedger,'get'|'acpRetirement'|'readOutput'|'handoffRevision'|'handoffLink'|'handoffPort'|'flagCancel'|'recentAcpRateLimits'|'recentFailedRetries'>;
type Store={ [K in keyof Methods]:(...args:Parameters<Methods[K]>)=>ReturnType<Methods[K]>|Promise<ReturnType<Methods[K]>> };
export type ManualHandoffRegistration=Readonly<{
  rateLimitTarget?:string;
  recordRateLimitConsent?:true;
  authorizeRateLimitFallback?:true;
  repeatedFailureTarget?:string;
  targets:readonly Readonly<{id:string;label:string}>[];
  /** Current attested policy for the old configuration, never inferred from the user request. */
  source(scope:HandoffScope,revision:string):Readonly<{agentId:string;access:HandoffAccess}>|undefined;
}>;
type Draft={
  who:Principal;sourceId:string;receiptId:string;driverId:string;request:HandoffRequest;plan:HandoffPlan;
  target:EnrolledHandoffTarget;expiresAt:number;submission?:Promise<string|undefined>;
};
const terminal=['succeeded','failed','cancelled'];
const profileId=/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const revision=/^[a-f0-9]{64}$/;
const compareOwner=(a:Principal,b:Principal)=>a.tenant===b.tenant&&a.actor===b.actor;
const ttl=180_000;
const rateLimitReviewMs=15*60_000;
const continueUnfinished='请根据已核对的交接摘要，继续原任务尚未完成的部分。不要重复已完成的操作；若无法确认目标或剩余步骤，先说明缺少什么。';
type Selection={targetAgentId:string;nextInstruction:string;artifactIds?:readonly string[]};

/** A short-lived private preview is inert; only submission can create a fresh approval task. */
export function createManualHandoff(store:Store,registration:HandoffRuntimeRegistration,
  ordinaryDriver:string,clock:()=>number=Date.now,listArtifacts?:(who:Principal,id:string)=>
    Promise<readonly Readonly<{id:string;name:string;sha256:string}>[]>,
  live?:Readonly<{workspace:string;configurationRevision:string;ownsHandle(id:string):boolean}>){
  const manual=registration.manual;
  if(!manual)return;
  const configured=manual.targets;
  if(!Array.isArray(configured)||configured.length<1||configured.length>8||
    new Set(configured.map(t=>t.id)).size!==configured.length||configured.some(t=>
      !profileId.test(t.id)||typeof t.label!=='string'||t.label.length<1||t.label.length>64||
      /[\x00-\x1f\x7f]/.test(t.label))||typeof manual.source!=='function')throw Error('接班登记配置无效');
  const targets=configured.map(t=>Object.freeze({id:t.id,label:t.label}));
  const autoTarget=manual.rateLimitTarget,repeatedTarget=manual.repeatedFailureTarget;
  let failureCursor='';
  if([autoTarget,repeatedTarget].some(id=>id!==undefined&&!targets.some(t=>t.id===id)))throw Error('自动接班目标未登记');
  const drafts=new Map<string,Draft>();
  const sourcePolicy=manual.source;
  let closed=false;
  async function retired(who:Principal,id:string){
    if(closed)return;
    const task=await store.get(who,id);
    if(task?.driverId!==ordinaryDriver||!terminal.includes(task.state)||!task.externalId||
      task.approval?.state!=='approved')return;
    const proof=await store.acpRetirement(who,id);
    if(!proof?.sourceConfigurationRevision||!revision.test(proof.sourceConfigurationRevision)||
      proof.attemptId!==task.externalId||proof.scope.threadId!==task.thread||
      proof.scope.tenant!==who.tenant||proof.scope.owner!==who.actor)return;
    const source=sourcePolicy(proof.scope,proof.sourceConfigurationRevision);
    if(!source||!profileId.test(source.agentId))return;
    return {task,proof,source,configurationRevision:proof.sourceConfigurationRevision};
  }
  function approvedTarget(scope:HandoffScope,id:string){
    if(closed)return;
    const option=targets.find(t=>t.id===id);
    if(!option)return;
    const enrolled=registration.lookupTarget(scope,id);
    if(!enrolled||enrolled.agentId!==id||enrolled.driverId!==registration.driverId||!revision.test(enrolled.revision)||
      enrolled.grant.owner!==scope.owner||enrolled.grant.workspace!==scope.workspace||
      enrolled.grant.root!==enrolled.agent.cwd)return;
    return {option,enrolled};
  }
  async function options(who:Principal,id:string){
    const old=await retired(who,id);
    if(!old||await store.handoffLink(who,id,registration.driverId,'next'))return [];
    return targets.filter(t=>t.id!==old.source.agentId&&approvedTarget(old.proof.scope,t.id)).map(t=>({id:t.id,label:t.label}));
  }
  // A review hint requires the current physical source and a distinct enrolled target with matching
  // enforced access. This read does not select a target, prepare a draft, or authorize an action.
  async function scopeReviewRevision(who:Principal,id:string,workspace:string){
    if(!live||workspace!==live.workspace||ordinaryDriver!=='local-acp'||registration.driverId!=='local-acp-handoff')return;
    const old=await retired(who,id);
    if(!old||old.task.state!=='failed'||old.task.cancelPending!==0||old.proof.rateLimitedAt!==undefined||
      old.proof.scope.workspace!==workspace||old.configurationRevision!==live.configurationRevision)return;
    const available=targets.some(t=>{
      const target=t.id!==old.source.agentId?approvedTarget(old.proof.scope,t.id)?.enrolled:undefined;
      return target&&target.revision!==old.configurationRevision&&target.enforcedAccess===old.source.access;
    });
    return available?old.configurationRevision:undefined;
  }
  async function stoppable(who:Principal,id:string){
    if(closed||!live)return;
    const task=await store.get(who,id);
    if(!task||task.driverId!==ordinaryDriver||!task.externalId||task.approval?.state!=='approved'||
      task.state!=='running'&&task.state!=='cancel_requested')return;
    const scope={tenant:who.tenant,owner:who.actor,threadId:task.thread,workspace:live.workspace};
    const source=sourcePolicy(scope,live.configurationRevision);
    if(!source||!targets.some(t=>t.id!==source.agentId&&approvedTarget(scope,t.id)?.enrolled.enforcedAccess===source.access))return;
    if(closed||task.state==='running'&&!live.ownsHandle(task.externalId))return;
    return {task,externalId:task.externalId,workspace:live.workspace};
  }
  async function phase(who:Principal,id:string){
    const running=await stoppable(who,id);
    if(running)return running.task.state==='running'?'stop-required' as const:'waiting' as const;
    if((await options(who,id)).length)return 'ready' as const;
  }
  async function stop(who:Principal,id:string,signal:AbortSignal){
    const running=await stoppable(who,id);
    if(!running||signal.aborted||closed||running.task.state!=='running'||!live?.ownsHandle(running.externalId))return false;
    // This only records the stop intent. The original runtime must prove exit independently.
    const result=await store.flagCancel(who,id,undefined,{driverId:ordinaryDriver,
      externalId:running.externalId,workspace:running.workspace});
    return result?.state==='cancel_requested';
  }
  async function catalog(who:Principal,id:string){
    const running=await stoppable(who,id);
    if(running)return {targets:[],artifacts:[],phase:running.task.state==='running'?'stop-required':'waiting'};
    const eligible=await options(who,id);
    const artifacts=eligible.length&&listArtifacts?await listArtifacts(who,id):[];
    return {targets:eligible,artifacts:artifacts.map(item=>({id:item.id,name:item.name}))};
  }
  function reaped(now:number){
    for(const [id,draft] of drafts)if(now>=draft.expiresAt)drafts.delete(id);
  }
  function hasFreshRateLimit(old:NonNullable<Awaited<ReturnType<typeof retired>>>){
    const at=old.proof.rateLimitedAt,now=clock();
    return old.task.state==='failed'&&old.task.cancelPending===0&&typeof at==='number'&&
      at<=now&&at>now-rateLimitReviewMs;
  }
  async function draftFor(who:Principal,id:string,requested:Selection,reason:'manual'|'repeated-failure'|'provider-unavailable'='manual'){
    const old=await retired(who,id);
    if(!old||await store.handoffLink(who,id,registration.driverId,'next')||requested.targetAgentId===old.source.agentId)return;
    if(reason==='provider-unavailable'&&(!hasFreshRateLimit(old)||requested.targetAgentId!==autoTarget))return;
    if(reason==='repeated-failure'&&(requested.targetAgentId!==repeatedTarget||old.task.state!=='failed'||
      old.task.cancelPending!==0||old.proof.rateLimitedAt!==undefined))return;
    const selected=approvedTarget(old.proof.scope,requested.targetAgentId),sourceRevision=await store.handoffRevision(who,id);
    if(!selected||sourceRevision===undefined)return;
    const ids=requested.artifactIds??[];
    if(ids.length>3||new Set(ids).size!==ids.length)return;
    const available=ids.length&&listArtifacts?await listArtifacts(who,id):[];
    const chosen=ids.map(id=>available.find(item=>item.id===id));
    if(chosen.some(item=>item===undefined))return;
    const references=chosen.filter(item=>item!==undefined);
    // Only acknowledged user-visible output. Never import the old prompt, raw tools, or private files.
    const chunks=await store.readOutput(who,id,0);
    const publicSummary=chunks.length?chunks.map(chunk=>chunk.text).join('').slice(0,2400):
      reason==='repeated-failure'?'原任务及单独审批的重试均已失败并退出，没有已确认的会话输出。':old.task.summary??'';
    const request:HandoffRequest={requestId:randomUUID(),reason,source:{scope:old.proof.scope,sessionId:id,
      agentId:old.source.agentId,configurationRevision:old.configurationRevision,attemptId:old.proof.attemptId,
      revision:sourceRevision,access:old.source.access,publicSummary,artifacts:references.map(({id,sha256})=>({id,sha256}))},target:{
      scope:old.proof.scope,agentId:selected.enrolled.agentId,configurationRevision:selected.enrolled.revision,
      access:selected.enrolled.enforcedAccess},nextInstruction:requested.nextInstruction};
    const plan=await prepareSessionHandoff(request).catch(()=>undefined);
    if(!plan||plan.effectiveAccess!==selected.enrolled.enforcedAccess||closed)return;
    const expiresAt=clock()+ttl;
    const draft:Draft={who:Object.freeze({...who}),sourceId:id,receiptId:old.proof.receiptId,driverId:old.task.driverId,
      request,plan,target:selected.enrolled,expiresAt};
    return {draft,review:{id:plan.requestId,digest:plan.digest,expiresAt,target:selected.option.label,access:plan.effectiveAccess,
      summary:plan.previousSummary,instruction:plan.nextInstruction,artifacts:references.map(({name})=>name)}};
  }
  async function preview(who:Principal,id:string,requested:Selection){
    const prepared=await draftFor(who,id,requested);
    if(!prepared||closed)return;
    reaped(clock());
    if(drafts.size>=48)return;
    drafts.set(prepared.draft.plan.requestId,prepared.draft);
    return prepared.review;
  }
  async function commitDraft(who:Principal,id:string,draft:Draft,admit?:(task:Task)=>Promise<boolean>){
    const old=await retired(who,id);
    if(!old||old.proof.receiptId!==draft.receiptId||admit&&!await admit(old.task))return;
    if(draft.plan.reason==='provider-unavailable'&&!hasFreshRateLimit(old))return;
    const result=await handoffSession(draft.request,await store.handoffPort(who,{
      retiredOnly:true,
      admission(plan){
        if(closed||clock()>=draft.expiresAt||plan.digest!==draft.plan.digest||
          plan.reason==='provider-unavailable'&&!hasFreshRateLimit(old))return;
        const source=sourcePolicy(plan.scope,old.configurationRevision);
        const selected=approvedTarget(plan.scope,plan.targetAgentId);
        if(!source||source.agentId!==draft.plan.fromAgentId||source.access!==draft.request.source.access||
          !selected||selected.enrolled!==draft.target||selected.enrolled.revision!==plan.targetConfigurationRevision||
          selected.enrolled.enforcedAccess!==plan.effectiveAccess)return;
        return {reviewedDigest:plan.digest,source:{scope:plan.scope,sessionId:id,attemptId:old.proof.attemptId,
          agentId:source.agentId,driverId:draft.driverId,configurationRevision:old.configurationRevision,access:source.access},
        target:{scope:plan.scope,agentId:selected.enrolled.agentId,driverId:selected.enrolled.driverId,
          configurationRevision:selected.enrolled.revision,maximumAccess:selected.enrolled.enforcedAccess,
          enforcedAccess:selected.enrolled.enforcedAccess}};
      },
      async retire(){
        if(admit&&!await admit(old.task))return;
        const proof=await store.acpRetirement(who,id);
        return proof?.receiptId===draft.receiptId?proof:undefined;
      },
    }));
    return result.state==='queued'?result.receipt.successorId:undefined;
  }
  async function coolingDown(who:Principal,sourceRevision:string){
    return !!autoTarget&&(await store.recentAcpRateLimits(who,ordinaryDriver,sourceRevision,clock()-providerCooldownMs,false)).length>0;
  }
  async function proposeRateLimitHandoffs(who:Principal,sourceRevision:string,admit:(task:Task)=>Promise<boolean>,tryAuthorized?:(id:string)=>Promise<boolean>){
    if(closed||!autoTarget)return;
    const candidates=await store.recentAcpRateLimits(who,ordinaryDriver,sourceRevision,clock()-rateLimitReviewMs,true);
    for(const id of candidates){
      if(closed)break;
      const task=await store.get(who,id);
      if(!task||!await admit(task))continue;
      if(tryAuthorized&&await tryAuthorized(id))continue;
      const prepared=await draftFor(who,id,{targetAgentId:autoTarget,nextInstruction:continueUnfinished},'provider-unavailable');
      // This is a proposal, not a dispatch. No generic claim or source approval can start it.
      if(prepared)await commitDraft(who,id,prepared.draft,admit);
    }
  }
  async function proposeRepeatedFailureHandoffs(who:Principal,enrollment:{workspace:string;configurationRevision:string},
    admit:(task:Task)=>Promise<boolean>){
    if(closed||!repeatedTarget||ordinaryDriver!=='local-acp')return;
    const candidates=await store.recentFailedRetries(who,enrollment,failureCursor);
    failureCursor=candidates.length===8?candidates[candidates.length-1]!:'';
    for(const id of candidates){
      if(closed)break;
      const task=await store.get(who,id);
      if(!task||!await admit(task))continue;
      const prepared=await draftFor(who,id,{targetAgentId:repeatedTarget,nextInstruction:continueUnfinished},'repeated-failure');
      // The owner opted into a *proposal*, not an alternate prompt. The DB checks both
      // linked approvals and both process exits again in the successor-creation transaction.
      if(prepared)await commitDraft(who,id,prepared.draft,admit);
    }
  }
  async function submit(who:Principal,id:string,selection:{id:string;digest:string}){
    reaped(clock());
    const draft=drafts.get(selection.id);
    if(closed||!draft||!compareOwner(draft.who,who)||draft.sourceId!==id||draft.plan.digest!==selection.digest)return;
    // Same draft clicks share the commit. Across restarts the durable source fence still prevents a second successor.
    draft.submission??=commitDraft(who,id,draft);
    const pending=draft.submission;
    try{
      const successor=await pending;
      if(!successor&&draft.submission===pending)draft.submission=undefined;
      return successor;
    }catch{
      if(draft.submission===pending)draft.submission=undefined;
      return undefined;
    }
  }
  return Object.freeze({phase,stop,catalog,scopeReviewRevision,preview,submit,coolingDown,proposeRateLimitHandoffs,proposeRepeatedFailureHandoffs,close(){closed=true;drafts.clear();}});
}
