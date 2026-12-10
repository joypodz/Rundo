import {createHash} from 'node:crypto';
import {checkHandoffAdmission,matchesHandoffLaunch,maxHandoffSummaryBytes,type HandoffArtifact,type HandoffAccess,type HandoffLaunchPin,type HandoffAdmission,type HandoffPort,type HandoffPlan,type HandoffRetirement} from '@rundo/core';
import type {Principal} from '@rundo/protocol';

export type HandoffAuthority=Readonly<{
  // Read independent, current runtime facts. Never echo request fields to satisfy these checks.
  admission(plan:HandoffPlan):HandoffAdmission|undefined;
  retire: HandoffPort['retire'];
  // This adapter may only read an already persisted exit receipt; it has no retirement side effect.
  retiredOnly?:true;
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
  // A plan annotation is not proof that a particular running Agent should be replaced.
  // Neither production ledger presently binds complexity evidence to an execution and target.
  return plan.reason!=='complexity'&&/^[a-f0-9]{64}$/.test(digest)&&createHash('sha256').update(JSON.stringify(facts)).digest('hex')===digest&&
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
  )${tail};
  CREATE TABLE IF NOT EXISTS ${prefix}handoff_launch_claims (
    successor_id TEXT PRIMARY KEY REFERENCES ${prefix}handoffs(successor_id),
    claim_id TEXT NOT NULL UNIQUE,
    action_digest TEXT NOT NULL,
    admitted INTEGER NOT NULL DEFAULT 0 CHECK (admitted IN (0,1))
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
  processGroupGone:true;backgroundClear:true;sourceConfigurationRevision?:string;issue?:'rate-limited';
}>;
export type RecordedAcpRetirement=HandoffRetirement & {sourceConfigurationRevision?:string;rateLimitedAt?:number};
export function validLocalAcpExit(who:Principal,proof:LocalAcpExitRecord){
  return proof.owner===who.actor&&uuid.test(proof.runId)&&uuid.test(proof.receiptId)&&
    objectId.test(proof.externalId)&&objectId.test(proof.sessionId)&&workspace.test(proof.workspace)&&
    proof.processGroupGone===true&&proof.backgroundClear===true&&
    (proof.sourceConfigurationRevision===undefined||/^[a-f0-9]{64}$/.test(proof.sourceConfigurationRevision))&&
    (proof.issue===undefined||proof.issue==='rate-limited'&&proof.sourceConfigurationRevision!==undefined);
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
  );
  CREATE TABLE IF NOT EXISTS ${prefix}acp_rate_limits (
    task_id TEXT PRIMARY KEY REFERENCES ${prefix}acp_retirement_configs(task_id) ON DELETE CASCADE,
    observed_at BIGINT NOT NULL CHECK(observed_at>=0)
  );`;
}

/** Filter on the exact owner, attempt and enrolled configuration before reading context. */
export function recentRateLimitSql(prefix:'runtime_'|'rundo_runtime_',due:boolean){
  const pg=prefix==='rundo_runtime_',param=(n:number)=>pg?'$'+n:'?';
  return `SELECT t.id FROM ${prefix}acp_rate_limits v
    JOIN ${prefix}acp_retirement_configs c ON c.task_id=v.task_id
    JOIN ${prefix}acp_retirements r ON r.task_id=v.task_id
    JOIN ${prefix}tasks t ON t.id=v.task_id AND t.external_id=r.external_id
    WHERE t.tenant=${param(1)} AND t.actor=${param(2)} AND t.driver_id=${param(3)}
      AND c.revision=${param(4)} AND v.observed_at>${param(5)}
      AND t.cancel_pending=${pg?'false':'0'}
      ${due?`AND t.channel='web' AND t.state='failed' AND NOT EXISTS
        (SELECT 1 FROM ${prefix}handoffs h WHERE h.source_id=t.id)`:''}
      ORDER BY v.observed_at,t.id LIMIT ${due?8:1}`;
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
export function launchPinSql(prefix:'runtime_'|'rundo_runtime_',intent:'inspect'|'claim'|'verify'|'review'='inspect'){
  const postgres=prefix==='rundo_runtime_',parameters=postgres?['$1','$2','$3']:['?','?','?'];
  const workspaces=postgres?'task_workspaces':'session_nodes';
  const claim=intent==='verify'? `JOIN ${prefix}handoff_launch_claims claim ON claim.successor_id=t.id
    AND claim.action_digest=a.action_digest AND claim.admitted=0`:'';
  const state=intent==='claim'||intent==='review'?"t.state='queued'":intent==='verify'?"t.state='submitting'":"t.state IN ('queued','submitting')";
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
    ${claim}
    WHERE t.tenant=${parameters[0]} AND t.actor=${parameters[1]} AND t.id=${parameters[2]}
      ${intent==='verify'? `AND claim.claim_id=${postgres?'$4':'?'}`:''}
      AND ${state} AND t.cancel_pending=${postgres?'false':'0'} AND t.external_id IS NULL
      AND old.state IN ('succeeded','failed','cancelled') AND a.state=${intent==='review'?"'pending'":"'approved'"}`;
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

export type HandoffLaunchInput=Readonly<{
  pin:HandoffLaunchPin;instruction:string;exactFallback?:true;automaticProviderReview?:true;repeatedFailureReview?:true;context:Readonly<{summary:string;artifacts:readonly HandoffArtifact[]}>;
}>;

/** Worker-only read of the sealed payload. Artifact content and paths never enter this envelope. */
export function approvedLaunchInput(row:LaunchRow|undefined,now:number):HandoffLaunchInput|undefined{
  const pin=approvedLaunchPin(row,now);
  if(!pin||!row)return;
  const {priorSummary:summary,artifacts,reason}=JSON.parse(row.context) as {priorSummary?:unknown;artifacts?:unknown;reason?:unknown};
  if(typeof summary!=='string'||Buffer.byteLength(summary)>maxHandoffSummaryBytes||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(summary)||!Array.isArray(artifacts)||artifacts.length>12)return;
  const refs:HandoffArtifact[]=[];
  for(const ref of artifacts){
    if(!ref||typeof ref.id!=='string'||!objectId.test(ref.id)||typeof ref.sha256!=='string'||
      !/^[a-f0-9]{64}$/.test(ref.sha256)||refs.some(item=>item.id===ref.id))return;
    refs.push(Object.freeze({id:ref.id,sha256:ref.sha256}));
  }
  return Object.freeze({pin,instruction:row.instruction,
    ...(reason==='provider-unavailable'?{automaticProviderReview:true as const}:{}),
    ...(reason==='repeated-failure'?{repeatedFailureReview:true as const}:{}),context:Object.freeze({summary,artifacts:Object.freeze(refs)})});
}

export type {LaunchRow};

export type ObserveHandoffLaunch=()=>Parameters<typeof matchesHandoffLaunch>[1]|undefined;

export function confirmHandoffLaunch(pin:HandoffLaunchPin,observe:ObserveHandoffLaunch,clock:()=>number){
  try{
    const observed=observe();
    return observed!==undefined&&matchesHandoffLaunch(pin,observed,clock());
  }catch{return false;}
}

/** Hold out competing tasks in the same recorded workspace while a handoff is active.
 * Treat unscoped legacy active rows as potential competitors rather than guessing. */
export function handoffWorkspaceFreeSql(prefix:'runtime_'|'rundo_runtime_',onlyHandoffs:boolean,task=prefix+'tasks'){
  const workspaces=prefix==='runtime_'?'session_nodes':'task_workspaces';
  return `NOT EXISTS(SELECT 1 FROM ${prefix}tasks active
    ${onlyHandoffs?`JOIN ${prefix}handoff_launch_claims h ON h.successor_id=active.id`:''}
    LEFT JOIN ${prefix}${workspaces} active_scope ON active_scope.task_id=active.id
    LEFT JOIN ${prefix}${workspaces} pending_scope ON pending_scope.task_id=${task}.id
    WHERE active.tenant=${task}.tenant AND active.actor=${task}.actor
      AND active.id<>${task}.id AND active.state IN ('submitting','running','cancel_requested')
      AND (active_scope.workspace=pending_scope.workspace OR active_scope.workspace IS NULL OR pending_scope.workspace IS NULL))`;
}

/** Only the dedicated launcher can reconcile a claim without a confirmed provider handle. */
export function notUnattachedHandoffSql(prefix:'runtime_'|'rundo_runtime_',task:string){
  return `(${task}.external_id IS NOT NULL OR NOT EXISTS(
    SELECT 1 FROM ${prefix}handoff_launch_claims h WHERE h.successor_id=${task}.id))`;
}


/** Candidate IDs for an enrolled runner, not a permission to start. Advance by ID so an
 * unavailable enrollment cannot permanently head-of-line block unrelated approved tasks. */
export function dueHandoffStartsSql(prefix:'runtime_'|'rundo_runtime_'){
  const p=prefix==='rundo_runtime_'?['$1','$2','$3','$4','$5','$6']:['?','?','?','?','?','?'];
  return `SELECT t.id FROM ${prefix}tasks t
    JOIN ${prefix}handoffs h ON h.successor_id=t.id AND h.target_driver=t.driver_id
    JOIN ${prefix}approvals a ON a.task_id=t.id
    WHERE t.tenant=${p[0]} AND t.actor=${p[1]} AND t.driver_id=${p[2]}
      AND t.id>${p[3]} AND t.state='queued' AND t.external_id IS NULL
      AND t.cancel_pending=${prefix==='rundo_runtime_'?'false':'0'} AND a.state='approved' AND a.expires_at>${p[4]}
      AND ${handoffWorkspaceFreeSql(prefix,false,'t')}
    ORDER BY t.id LIMIT ${p[5]}`;
}


function handoffLineage(prefix:'runtime_'|'rundo_runtime_'){
  return `FROM ${prefix}handoffs h
    JOIN ${prefix}tasks previous ON previous.id=h.source_id AND previous.external_id=h.source_attempt
    JOIN ${prefix}tasks successor ON successor.id=h.successor_id AND successor.driver_id=h.target_driver
      AND previous.tenant=successor.tenant AND previous.actor=successor.actor AND previous.thread=successor.thread
      AND previous.channel=successor.channel AND previous.installation=successor.installation
    JOIN ${prefix}acp_retirements proof ON proof.task_id=previous.id AND proof.external_id=h.source_attempt
      AND proof.receipt_id=h.retirement_receipt`;
}
export function handoffLinkSql(prefix:'runtime_'|'rundo_runtime_',direction:'next'|'previous'){
  const p=prefix==='rundo_runtime_'?['$1','$2','$3','$4']:['?','?','?','?'];
  const from=direction==='next'?'previous':'successor',to=direction==='next'?'successor':'previous';
  return `SELECT ${to}.id,${to}.state ${handoffLineage(prefix)}
    WHERE ${from}.tenant=${p[0]} AND ${from}.actor=${p[1]} AND ${from}.id=${p[2]} AND successor.driver_id=${p[3]}`;
}
export function handoffInboxFilter(prefix:'runtime_'|'rundo_runtime_'){
  return `EXISTS(SELECT 1 ${handoffLineage(prefix)} WHERE successor.id=t.id)`;
}


export function expiredHandoffApprovalsSql(prefix:'runtime_'|'rundo_runtime_'){
  const pg=prefix==='rundo_runtime_',p=pg?['$1','$2','$3','$4']:['?','?','?','?'];
  return `SELECT t.id FROM ${prefix}tasks t
    JOIN ${prefix}handoffs h ON h.successor_id=t.id AND h.target_driver=t.driver_id
    JOIN ${prefix}approvals a ON a.task_id=t.id
    WHERE t.tenant=${p[0]} AND t.actor=${p[1]} AND t.driver_id=${p[2]}
      AND t.state='queued' AND t.external_id IS NULL AND a.state IN ('pending','approved') AND a.expires_at<=${p[3]}
    ORDER BY a.expires_at,t.id LIMIT 16${pg?' FOR UPDATE OF t,a':''}`;
}
