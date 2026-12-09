import {createHash} from 'node:crypto';
import {checkHandoffAdmission,type HandoffAccess,type HandoffLaunchPin,type HandoffAdmission,type HandoffPort,type HandoffPlan,type HandoffRetirement} from '@rundo/core';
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

type HandoffSeal=Readonly<{
  tenant:string;actor:string;thread:string;workspace:string;channel:string;installation:string;
  id:string;driverId:string;instruction:string;approvalId:string;expiresAt:number;
  sourceId:string;sourceAttempt:string;retirementReceipt:string;planDigest:string;context:string;
}>;
type LaunchRow=Omit<HandoffSeal,'expiresAt'> & {expiresAt:number|string;
  targetDriver:string;actionDigest:string;watermark:number|string};

export function handoffStartDigest(data:HandoffSeal){
  return createHash('sha256').update(JSON.stringify(['rundo/handoff-start/v2',data.tenant,data.actor,data.thread,
    data.workspace,data.channel,data.installation,data.id,data.driverId,data.instruction,data.approvalId,data.expiresAt,
    data.sourceId,data.sourceAttempt,data.retirementReceipt,data.planDigest,data.context])).digest('hex');
}

/** Query all fields in one snapshot; callers must not stitch an approval onto a later task read. */
export function launchPinSql(prefix:'runtime_'|'rundo_runtime_'){
  const postgres=prefix==='rundo_runtime_',parameters=postgres?['$1','$2','$3']:['?','?','?'];
  const workspaces=postgres?'task_workspaces':'session_nodes';
  return `SELECT t.tenant,t.actor,t.thread,t.channel,t.installation,t.id,t.driver_id AS "driverId",
    t.text AS instruction,w.workspace,h.target_driver AS "targetDriver",h.source_id AS "sourceId",
    h.source_attempt AS "sourceAttempt",h.retirement_receipt AS "retirementReceipt",h.plan_digest AS "planDigest",
    h.context_json AS context,a.id AS "approvalId",a.expires_at AS "expiresAt",a.action_digest AS "actionDigest",c.watermark
    FROM ${prefix}tasks t JOIN ${prefix}handoffs h ON h.successor_id=t.id
    JOIN ${prefix}approvals a ON a.task_id=t.id
    JOIN ${prefix}${workspaces} w ON w.task_id=t.id
    JOIN ${prefix}tasks old ON old.id=h.source_id AND old.tenant=t.tenant AND old.actor=t.actor
      AND old.thread=t.thread AND old.channel=t.channel AND old.installation=t.installation AND old.external_id=h.source_attempt
    JOIN ${prefix}acp_retirements r ON r.task_id=old.id AND r.external_id=h.source_attempt
      AND r.receipt_id=h.retirement_receipt AND r.workspace=w.workspace
    JOIN ${prefix}acp_retirement_configs ec ON ec.task_id=old.id
    JOIN ${prefix}clock c ON c.singleton=1
    WHERE t.tenant=${parameters[0]} AND t.actor=${parameters[1]} AND t.id=${parameters[2]}
      AND t.state IN ('queued','submitting') AND t.cancel_pending=${postgres?'false':'0'} AND t.external_id IS NULL
      AND old.state IN ('succeeded','failed','cancelled') AND a.state='approved'`;
}

export function approvedLaunchPin(row:LaunchRow|undefined,now:number):HandoffLaunchPin|undefined{
  if(!row||row.driverId!==row.targetDriver||!workspace.test(row.workspace)||!uuid.test(row.id)||
    !uuid.test(row.approvalId)||!Number.isSafeInteger(now)||now<0)return;
  const expiresAt=Number(row.expiresAt),watermark=Number(row.watermark);
  if(!Number.isSafeInteger(expiresAt)||!Number.isSafeInteger(watermark)||expiresAt<=Math.max(now,watermark)||
    typeof row.context!=='string'||row.context.length>10_000||handoffStartDigest({...row,expiresAt})!==row.actionDigest)return;
  try{
    const value=JSON.parse(row.context) as {targetAgentId:string;targetConfigurationRevision:string;effectiveAccess:HandoffAccess};
    if(typeof value?.targetAgentId!=='string'||!objectId.test(value.targetAgentId)||
      typeof value.targetConfigurationRevision!=='string'||!objectId.test(value.targetConfigurationRevision)||
      !['read','approved-writes','unrestricted'].includes(value.effectiveAccess))return;
    // No task text, previous summary, credentials, or artifacts in this metadata.
    return Object.freeze({scope:Object.freeze({tenant:row.tenant,owner:row.actor,threadId:row.thread,workspace:row.workspace}),
      taskId:row.id,planDigest:row.planDigest,targetDriverId:row.driverId,targetAgentId:value.targetAgentId,
      targetConfigurationRevision:value.targetConfigurationRevision,effectiveAccess:value.effectiveAccess,
      approvalId:row.approvalId,actionDigest:row.actionDigest,expiresAt,
      instructionDigest:createHash('sha256').update(row.instruction).digest('hex')});
  }catch{return;}
}

export type {LaunchRow};
