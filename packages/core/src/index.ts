export type ExecutionTickFacts=Readonly<{
  state:string;
  pendingApproval:boolean;
  externalId?:string|null;
  recoveryLookup:boolean;
}>;
export type ExecutionTickDecision=
  | {kind:'expire-approval'|'try-start'|'noop';claimRecovery:false}
  | {kind:'lookup-start'|'defer-recovery';claimRecovery:true}
  | {kind:'poll-existing';claimRecovery:true;externalId:string}
  | {kind:'noop';claimRecovery:true};

/** Pure scheduling policy. A decision is not a DB claim or authorization to launch. */
export function decideExecutionTick(facts:ExecutionTickFacts):ExecutionTickDecision{
  switch(facts.state){
    case 'queued':return {kind:facts.pendingApproval?'expire-approval':'try-start',claimRecovery:false};
    case 'submitting':return {kind:facts.recoveryLookup?'lookup-start':'defer-recovery',claimRecovery:true};
    case 'running':
    case 'cancel_requested':
      return facts.externalId?{kind:'poll-existing',claimRecovery:true,externalId:facts.externalId}:
        {kind:'noop',claimRecovery:true};
    default:return {kind:'noop',claimRecovery:false};
  }
}


export {AcpV2FollowUpGate} from './session/acp-v2-follow-up-gate.ts';

export {ChildLeaseMs,ChildLifetimeMs,messageWindowDueAt,childLeaseAtStart,childLeaseAfterRenewal} from './session/timing.ts';

export {SessionToolNames,sessionTools,permitsSessionTool,type SessionNode,type SessionToolName} from './session/policy.ts';
export {initialPromptWithRules,ownerGlobalRuleScope} from './session/initial-rules.ts';
export {memoryWorkerWakeBus,type WorkerWakeBus} from './bus/worker-wake.ts';
export {createStateBus,memoryStateBus,stateBusWorkerWake,stateBusChannels,type StateBus,type StateBusChannel,type StateBusEvent,type StateLease,type ExpiringStateStore} from './bus/state.ts';
export {handoffSession,prepareSessionHandoff,maxHandoffSummaryBytes,
  type HandoffPort,type HandoffRequest,type HandoffResult,type HandoffPlan,
  type HandoffScope,type HandoffReason,type HandoffSource,type HandoffTarget,
  type HandoffRetirement,type HandoffReceipt,type HandoffArtifact,type HandoffAccess} from './session/handoff.ts';
export {checkHandoffAdmission,type HandoffAdmission} from './session/handoff-admission.ts';
export {createProviderBreaker,providerCooldownMs,type ProviderFailure,type ProviderAvailability} from './routing/provider-breaker.ts';
export {matchesHandoffLaunch,type HandoffLaunchPin} from './session/handoff-admission.ts';
export {prepareRateLimitFallbackIntent,type RateLimitFallbackIntentV1,type RateLimitFallbackFacts} from './session/fallback-intent.ts';
export {imAssociationLabel,chooseImAssociation} from './routing/im-association.ts';
