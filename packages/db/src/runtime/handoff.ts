import {createHash} from 'node:crypto';
import {checkHandoffAdmission,type HandoffAdmission,type HandoffPort,type HandoffPlan,type HandoffRetirement} from '@rundo/core';
import type {Principal} from '@rundo/protocol';

export type HandoffAuthority=Readonly<{
  // Read independent, current runtime facts. Never echo request fields to satisfy these checks.
  admission(plan:HandoffPlan):HandoffAdmission|undefined;
  retire: HandoffPort['retire'];
}>;

export function resolveHandoffAdmission(authority:HandoffAuthority,plan:HandoffPlan,sourceDriverId:string){
  try{
    const result=checkHandoffAdmission(plan,authority.admission(plan));
    return result?.sourceDriverId===sourceDriverId?result:undefined;
  }catch{
    // Missing, revoked or malformed observations must not create an approval or a claim.
    return undefined;
  }
}

const objectId=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const workspace=/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function validHandoffPlan(who:Principal,plan:HandoffPlan){
  const {digest,...facts}=plan;
  return /^[a-f0-9]{64}$/.test(digest)&&createHash('sha256').update(JSON.stringify(facts)).digest('hex')===digest&&
    plan.scope.tenant===who.tenant&&plan.scope.owner===who.actor&&uuid.test(plan.fromSessionId)&&
    uuid.test(plan.requestId)&&objectId.test(plan.fromAttemptId)&&workspace.test(plan.scope.workspace);
}

export function validHandoffRetirement(who:Principal,plan:HandoffPlan,proof:HandoffRetirement){
  return proof.state==='confirmed-stopped'&&proof.backgroundClear===true&&objectId.test(proof.receiptId)&&
    proof.attemptId===plan.fromAttemptId&&proof.sessionId===plan.fromSessionId&&proof.scope.tenant===who.tenant&&
    proof.scope.owner===who.actor&&proof.scope.workspace===plan.scope.workspace&&proof.scope.threadId===plan.scope.threadId;
}

export function handoffContext(plan:HandoffPlan){
  return JSON.stringify({sourceAgentId:plan.fromAgentId,targetAgentId:plan.targetAgentId,
    targetConfigurationRevision:plan.targetConfigurationRevision,effectiveAccess:plan.effectiveAccess,
    reason:plan.reason,priorSummary:plan.previousSummary,artifacts:plan.artifacts});
}

function handoffMigration(prefix:'runtime_'|'rundo_runtime_',tail:string){
  return `CREATE TABLE IF NOT EXISTS ${prefix}handoffs (
    source_id TEXT PRIMARY KEY REFERENCES ${prefix}tasks(id),
    source_attempt TEXT NOT NULL,
    plan_digest TEXT NOT NULL,
    fence TEXT NOT NULL UNIQUE,
    target_driver TEXT NOT NULL,
    successor_id TEXT UNIQUE REFERENCES ${prefix}tasks(id),
    retirement_receipt TEXT,
    context_json TEXT,
    CHECK ((successor_id IS NULL AND retirement_receipt IS NULL AND context_json IS NULL) OR
      (successor_id IS NOT NULL AND retirement_receipt IS NOT NULL AND context_json IS NOT NULL))
  )${tail};`;
}

export const sqliteHandoffMigration=handoffMigration('runtime_',' WITHOUT ROWID');
export const postgresHandoffMigration=`
  CREATE TABLE IF NOT EXISTS rundo_runtime_task_workspaces (
    task_id text PRIMARY KEY REFERENCES rundo_runtime_tasks(id) ON DELETE CASCADE,
    workspace text NOT NULL
  );
  ${handoffMigration('rundo_runtime_','')}`;

export type LocalAcpExitRecord=Readonly<{
  receiptId:string;runId:string;externalId:string;sessionId:string;owner:string;workspace:string;
  processGroupGone:true;backgroundClear:true;sourceConfigurationRevision?:string;
}>;
export function validLocalAcpExit(who:Principal,proof:LocalAcpExitRecord){
  return proof.owner===who.actor&&uuid.test(proof.runId)&&uuid.test(proof.receiptId)&&
    objectId.test(proof.externalId)&&objectId.test(proof.sessionId)&&workspace.test(proof.workspace)&&
    proof.processGroupGone===true&&proof.backgroundClear===true&&
    (proof.sourceConfigurationRevision===undefined||/^[a-f0-9]{64}$/.test(proof.sourceConfigurationRevision));
}
export function acpRetirementMigration(prefix:'runtime_'|'rundo_runtime_'){
  return `CREATE TABLE IF NOT EXISTS ${prefix}acp_retirements (
    task_id TEXT PRIMARY KEY REFERENCES ${prefix}tasks(id) ON DELETE CASCADE,
    external_id TEXT NOT NULL,
    workspace TEXT NOT NULL,
    session_id TEXT NOT NULL,
    receipt_id TEXT NOT NULL UNIQUE
  );
  CREATE TABLE IF NOT EXISTS ${prefix}acp_retirement_configs (
    task_id TEXT PRIMARY KEY REFERENCES ${prefix}acp_retirements(task_id) ON DELETE CASCADE,
    revision TEXT NOT NULL
  );`;
}
