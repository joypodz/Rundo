import {randomUUID} from 'node:crypto';
import {handoffSession,type HandoffScope,type RateLimitFallbackIntentV1} from '@rundo/core';
import type {Principal} from '@rundo/protocol';
import type {SqliteRuntimeLedger} from '@rundo/db/runtime-ledger';
import type {HandoffRuntimeRegistration} from '../runtime/handoff-acp-worker.ts';

type Enrollment=Readonly<{workspace:string;configurationRevision:string}>;
export function fallbackProfiles(who:Principal,source:Enrollment,registration:HandoffRuntimeRegistration){
  const scope=Object.freeze({tenant:who.tenant,owner:who.actor,workspace:source.workspace,threadId:'direct' as const});
  const targetId=registration.manual?.rateLimitTarget;
  const from=registration.manual?.source(scope,source.configurationRevision),to=targetId&&registration.lookupTarget(scope,targetId);
  if(!from||from.access!=='unrestricted'||!to||to.driverId!=='local-acp-handoff'||to.agentId!==targetId||
    to.enforcedAccess!=='unrestricted'||to.grant.workspace!==scope.workspace||to.grant.owner!==who.actor||
    to.grant.root!==to.agent.cwd)return;
  return {scope,from,to};
}
export function sameFallbackProfiles(who:Principal,i:RateLimitFallbackIntentV1,source:Enrollment,reg:HandoffRuntimeRegistration){
  const p=fallbackProfiles(who,source,reg);
  return !!p&&who.tenant===i.tenant&&who.actor===i.owner&&i.workspace===source.workspace&&source.configurationRevision===i.sourceRevision&&
    i.sourceAgentId===p.from.agentId&&i.targetAgentId===p.to.agentId&&i.targetRevision===p.to.revision;
}

/** Enqueue only from storage/host evidence, never from an HTTP status, a supplied
 * "failure" flag or output from the previous process. Reuse the normal handoff primitive. */
export function authorizedFallbackPump(ledger:SqliteRuntimeLedger,grants:ReturnType<SqliteRuntimeLedger['openFallbackLaunches']>,
  owner:Principal,source:Enrollment,reg:HandoffRuntimeRegistration,closed:()=>boolean){
  return async(id:string)=>{
    const grant=await grants.armed(owner,id);
    if(!grant)return false;
    const i=grant.intent,proof=ledger.acpRetirement(owner,id),revision=ledger.handoffRevision(owner,id);
    if(closed()||revision===undefined||proof?.rateLimitedAt===undefined||proof.sourceConfigurationRevision!==i.sourceRevision||
      !sameFallbackProfiles(owner,i,source,reg))return true;
    const scope:HandoffScope={tenant:i.tenant,owner:i.owner,workspace:i.workspace,threadId:'direct'};
    await handoffSession({requestId:randomUUID(),reason:'provider-unavailable',source:{scope,sessionId:id,
      agentId:i.sourceAgentId,configurationRevision:i.sourceRevision,attemptId:proof.attemptId,revision,access:i.access,
      publicSummary:'',artifacts:[]},target:{scope,agentId:i.targetAgentId,configurationRevision:i.targetRevision,access:i.access},
      nextInstruction:i.instruction},ledger.handoffPort(owner,{retiredOnly:true,admission(plan){
        if(closed()||!sameFallbackProfiles(owner,i,source,reg))return;
        return {reviewedDigest:plan.digest,source:{scope,sessionId:id,attemptId:proof.attemptId,agentId:i.sourceAgentId,
          driverId:'local-acp',configurationRevision:i.sourceRevision,access:i.access},target:{scope,agentId:i.targetAgentId,
          driverId:reg.driverId,configurationRevision:i.targetRevision,maximumAccess:i.access,enforcedAccess:i.access}};
      },async retire(){const fresh=ledger.acpRetirement(owner,id);return fresh?.receiptId===proof.receiptId?fresh:undefined;}},grant));
    // Even when held by a budget or a stale pin, never replace an armed grant with a different handoff.
    return true;
  };
}
