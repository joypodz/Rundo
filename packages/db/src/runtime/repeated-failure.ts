import {readSelectedClaim} from './acp-selection.ts';
import {retryApprovalMs} from './acp-retry.ts';
import {failedAttemptSql,projectFailedAcpAttempt} from './failed-acp-attempt.ts';

type Prefix='runtime_'|'rundo_runtime_';
// Only recently *requested* explicit retries are eligible. Never resurrect an old job at startup.
const reviewWindowMs=900_000;

/** Candidate IDs are hints only. The handoff port rechecks both receipts atomically at enqueue. */
export function retryCandidatesSql(p:Prefix){
  const pg=p==='rundo_runtime_',arg=(n:number)=>pg?'$'+n:'?';
  return `SELECT l.retry_id AS id FROM ${p}acp_retry_links l
    JOIN ${p}tasks t ON t.id=l.retry_id AND t.state='failed' AND NOT t.cancel_pending
    JOIN ${p}approvals a ON a.task_id=t.id AND a.state='approved'
    JOIN ${p}acp_retirements r ON r.task_id=t.id AND r.external_id=t.external_id
    WHERE t.tenant=${arg(1)} AND t.actor=${arg(2)} AND r.workspace=${arg(3)} AND l.revision=${arg(4)}
      AND l.retry_id>${arg(5)} AND a.expires_at>${pg?'$6::bigint':arg(6)}-${reviewWindowMs-retryApprovalMs}
      AND NOT EXISTS(SELECT 1 FROM ${p}handoffs h WHERE h.source_id=l.retry_id)
    ORDER BY l.retry_id LIMIT 8`;
}

/** Both sides of the immutable edge in one statement, including checks for changed task intent. */
export function repeatedFailureSql(p:Prefix,followups=false){
  const pg=p==='rundo_runtime_',arg=(n:number)=>pg?'$'+n+'::text':'?';
  return `WITH i(tenant,actor,id,workspace,revision,watermark) AS
    (SELECT ${[1,2,3,4,5].map(arg).join(',')},watermark FROM ${p}clock WHERE singleton=1),
    link AS (SELECT l.* FROM ${p}acp_retry_links l JOIN i ON i.id=l.retry_id AND i.revision=l.revision)
    ${failedAttemptSql(p,true)}
    ${pg?'':`AND NOT EXISTS (SELECT 1 FROM runtime_session_nodes s WHERE s.parent_id IN(link.source_id,link.retry_id))`}
    ${followups?'AND NOT EXISTS (SELECT 1 FROM runtime_followups f WHERE f.task_id IN(link.source_id,link.retry_id))':''}`;
}
export function verifiedFailurePair(rows:Record<string,unknown>[],clock:number):boolean{
  if(rows.length!==2||!Number.isSafeInteger(clock)||clock<0)return false;
  const old=rows.find(r=>r.taskId===r.sourceId),child=rows.find(r=>r.taskId===r.retryId);
  const a=projectFailedAcpAttempt(old),b=projectFailedAcpAttempt(child);
  if(!old||!child||!a||!b||a.owner!==b.owner||a.tenant!==b.tenant||a.workspace!==b.workspace||
    a.taskId===b.taskId||a.approvalId===b.approvalId||a.externalId===b.externalId||a.retirementId===b.retirementId||
    a.actionDigest===b.actionDigest||a.externalId!==child.sourceAttempt||a.retirementId!==child.sourceRetirement||
    a.approvalId!==child.sourceApproval||a.actionDigest!==child.sourceDigest||a.configurationRevision!==child.linkRevision||
    b.configurationRevision!==child.linkRevision||old.text!==child.text||old.binding!==child.binding)return false;
  const watermark=Number(child.watermark),requestedAt=Number(child.expiresAt)-retryApprovalMs;
  const now=Math.max(watermark,clock);
  if(!Number.isSafeInteger(watermark)||!Number.isSafeInteger(requestedAt)||requestedAt<0||
    now<requestedAt||now-requestedAt>=reviewWindowMs)return false;
  // Recompute both independently approved action digests, including the full immutable model/effort and prompt.
  try{
    for(const [row,proof] of [[old,a],[child,b]] as const){
      if(typeof row.text!=='string'||!Number.isSafeInteger(Number(row.expiresAt)))return false;
      readSelectedClaim({tenant:proof.tenant,actor:proof.owner},{id:proof.taskId,channel:'web',installation:'runtime',
        thread:'direct',driverId:'local-acp',text:row.text,approval:{id:proof.approvalId,
          actionDigest:proof.actionDigest,expiresAt:Number(row.expiresAt)}},proof.workspace,row.binding,proof.configurationRevision);
    }
    return true;
  }catch{return false;}
}
