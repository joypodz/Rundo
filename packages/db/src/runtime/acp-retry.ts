import {randomUUID} from 'node:crypto';
import type {AcpSelectionV1} from '@rundo/protocol/acp-selection';
import {explicitStartDigest} from './acp-selection.ts';
import type {FailedAcpAttempt} from './failed-acp-attempt.ts';

export type AcpRetryInspection=Readonly<{proof:FailedAcpAttempt}&(
  {kind:'existing';receipt:AcpRetryReceipt}|{kind:'ready';text:string;selection:AcpSelectionV1})>;
export const retryApprovalMs=180_000;
type Prefix='runtime_'|'rundo_runtime_';
export type AcpRetryReview=Readonly<{
  action:'prepare-new-approval';approvalId:string;actionDigest:string;externalId:string;retirementId:string;
}>;
export type AcpRetryReceipt=Readonly<{kind:'retry-review';sourceTaskId:string;taskId:string;approvalId:string;created:boolean}>;
export function matchesRetryReview(proof:FailedAcpAttempt|undefined,review:AcpRetryReview):proof is FailedAcpAttempt{
  return !!proof&&review?.action==='prepare-new-approval'&&review.approvalId===proof.approvalId&&
    review.actionDigest===proof.actionDigest&&review.externalId===proof.externalId&&review.retirementId===proof.retirementId;
}
export function acpRetryMigration(p:Prefix){
  return `CREATE TABLE IF NOT EXISTS ${p}acp_retry_links(
    source_id TEXT PRIMARY KEY REFERENCES ${p}tasks(id),retry_id TEXT NOT NULL UNIQUE REFERENCES ${p}tasks(id),
    source_attempt TEXT NOT NULL,source_retirement TEXT NOT NULL,source_approval TEXT NOT NULL,source_digest TEXT NOT NULL,
    revision TEXT NOT NULL CHECK(length(revision)=64),CHECK(source_id<>retry_id)
  );`;
}

/** Exact replay only, including after a restart. A retry child cannot itself create another retry. */
export function existingRetrySql(p:Prefix){
  const param=p==='runtime_'?'?':'$1';
  return `SELECT l.source_id AS "sourceTaskId",l.retry_id AS "taskId",a.id AS "approvalId",
    l.source_attempt AS "sourceAttempt",l.source_retirement AS "sourceRetirement",l.source_approval AS "sourceApproval",
    l.source_digest AS "sourceDigest",l.revision
    FROM ${p}acp_retry_links l JOIN ${p}tasks old ON old.id=l.source_id
    JOIN ${p}tasks child ON child.id=l.retry_id AND child.tenant=old.tenant AND child.actor=old.actor
      AND child.driver_id=old.driver_id AND child.channel=old.channel AND child.installation=old.installation AND child.thread=old.thread
    JOIN ${p}approvals a ON a.task_id=child.id
    WHERE l.source_id=${param} OR l.retry_id=${param}`;
}
export function replayRetry(row:Record<string,unknown>,proof:FailedAcpAttempt):AcpRetryReceipt|undefined{
  if(row.sourceTaskId!==proof.taskId||row.sourceAttempt!==proof.externalId||row.sourceRetirement!==proof.retirementId||
    row.sourceApproval!==proof.approvalId||row.sourceDigest!==proof.actionDigest||row.revision!==proof.configurationRevision||
    typeof row.taskId!=='string'||typeof row.approvalId!=='string')return;
  return {kind:'retry-review',sourceTaskId:proof.taskId,taskId:row.taskId,approvalId:row.approvalId,created:false};
}

/** Called in the same write transaction as the scoped failure re-read. Reuse the *effective* approved
 * prompt, not a fresh expansion of rules. The new model pin and approval use the normal launch digest. */
export function retryWrites(p:Prefix,proof:FailedAcpAttempt,text:string,selection:AcpSelectionV1,now:number){
  const taskId=randomUUID(),approvalId=randomUUID(),expiresAt=now+retryApprovalMs;
  const who={tenant:proof.tenant,actor:proof.owner},binding=JSON.stringify(selection);
  const digest=explicitStartDigest(who,taskId,text,proof.workspace,approvalId,expiresAt,binding);
  type Statement=readonly [string,(string|number)[]];
  function stmt(sql:string,...params:(string|number)[]):Statement{
    let i=0;
    return [p==='runtime_'?sql:sql.replace(/\?/g,()=>'$'+String(++i)),params];
  }
  const writes=[
    stmt(`INSERT INTO ${p}tasks(id,tenant,actor,channel,installation,thread,message_id,text,driver_id,state)
      VALUES(?,?,?,'web','runtime','direct',?,?,'local-acp','queued')`,taskId,who.tenant,who.actor,randomUUID(),text),
    p==='runtime_'?
      stmt(`INSERT INTO ${p}session_nodes VALUES(?,?,NULL,?,'direct',0)`,taskId,taskId,proof.workspace):
      stmt(`INSERT INTO ${p}task_workspaces VALUES(?,?)`,taskId,proof.workspace),
    stmt(`INSERT INTO ${p}acp_selections(task_id,revision,binding) VALUES(?,?,?)`,taskId,proof.configurationRevision,binding),
    stmt(`INSERT INTO ${p}approvals(id,task_id,action_digest,expires_at,state) VALUES(?,?,?,?,'pending')`,approvalId,taskId,digest,expiresAt),
    stmt(`INSERT INTO ${p}acp_retry_links(source_id,retry_id,source_attempt,source_retirement,source_approval,source_digest,revision)
      VALUES(?,?,?,?,?,?,?)`,proof.taskId,taskId,proof.externalId,proof.retirementId,proof.approvalId,proof.actionDigest,proof.configurationRevision),
  ];
  return {writes,receipt:{kind:'retry-review',sourceTaskId:proof.taskId,taskId,approvalId,created:true} satisfies AcpRetryReceipt};
}
