import type {HandoffAccess,HandoffPlan,HandoffScope} from './handoff.ts';

/** Runtime facts from the original execution receipt and a fresh trusted enrollment lookup.
 * A declared ACP capability or UI permission label is not an enforcement observation. */
export type HandoffAdmission=Readonly<{
  reviewedDigest:string;
  source:Readonly<{
    scope:HandoffScope;sessionId:string;attemptId:string;agentId:string;driverId:string;
    configurationRevision:string;access:HandoffAccess;
  }>;
  target:Readonly<{
    scope:HandoffScope;agentId:string;driverId:string;configurationRevision:string;
    maximumAccess:HandoffAccess;enforcedAccess:HandoffAccess;
  }>;
}>;

const driver=/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
function level(access:HandoffAccess):number{
  return access==='read'?0:access==='approved-writes'?1:access==='unrestricted'?2:-1;
}
function sameScope(left:HandoffScope,right:HandoffScope){
  return left.tenant===right.tenant&&left.owner===right.owner&&left.threadId===right.threadId&&left.workspace===right.workspace;
}

/** Admit only the exact reviewed plan and a target runtime that enforces its permission.
 * Re-run with fresh observations at commit and, separately, before launching a successor. */
export function checkHandoffAdmission(plan:HandoffPlan,facts:HandoffAdmission|undefined){
  if(!facts||facts.reviewedDigest!==plan.digest)return;
  const {source,target}=facts;
  const sourceAccess=level(source.access),targetAccess=level(target.maximumAccess),effective=level(plan.effectiveAccess);
  if(!sameScope(plan.scope,source.scope)||!sameScope(plan.scope,target.scope)||
    source.sessionId!==plan.fromSessionId||source.attemptId!==plan.fromAttemptId||
    source.agentId!==plan.fromAgentId||source.configurationRevision!==plan.sourceConfigurationRevision||
    target.agentId!==plan.targetAgentId||target.configurationRevision!==plan.targetConfigurationRevision||
    typeof source.driverId!=='string'||typeof target.driverId!=='string'||
    !driver.test(source.driverId)||!driver.test(target.driverId)||
    sourceAccess<0||targetAccess<0||effective<0||effective!==Math.min(sourceAccess,targetAccess)||
    target.enforcedAccess!==plan.effectiveAccess)return;
  return Object.freeze({sourceDriverId:source.driverId,targetDriverId:target.driverId});
}
