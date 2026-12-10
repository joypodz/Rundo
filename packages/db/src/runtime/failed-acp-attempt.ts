import {RemoteStatus} from '@rundo/protocol/execution';
import type {Principal} from '@rundo/protocol';
import type {AcpEnrollment} from './acp-selection.ts';

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const id=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const revision=/^[a-f0-9]{64}$/;
type Prefix='runtime_'|'rundo_runtime_';
/** A receipt for one independently approved execution. It is *not* a multi-attempt intent ID. */
export type FailedAcpAttempt=Readonly<{
  tenant:string;owner:string;workspace:string;configurationRevision:string;
  taskId:string;externalId:string;retirementId:string;approvalId:string;actionDigest:string;
}>;

export function failedAttemptKey(who:Principal,taskId:string,scope:AcpEnrollment){
  if(!who?.tenant||!who.actor||!uuid.test(taskId)||typeof scope?.configurationRevision!=='string'||
    !revision.test(scope.configurationRevision)||typeof scope.workspace!=='string'||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(scope.workspace))return;
  return [who.tenant,who.actor,taskId,scope.workspace,scope.configurationRevision] as const;
}

/** One statement, one snapshot. Never look for other tasks by thread, prompt, timestamps or names. */
export function failedAttemptSql(p:Prefix){
  const pg=p==='rundo_runtime_',arg=(n:number)=>pg?'$'+n:'?';
  return `SELECT t.tenant,t.actor AS owner,t.id AS "taskId",t.external_id AS "externalId",
      r.workspace,r.receipt_id AS "retirementId",c.revision AS "configurationRevision",
      a.id AS "approvalId",a.action_digest AS "actionDigest",f.status,t.summary
    FROM ${p}tasks t JOIN ${p}approvals a ON a.task_id=t.id AND a.state='approved'
    JOIN ${p}final_receipts f ON f.task_id=t.id AND f.external_id=t.external_id
    JOIN ${p}acp_retirements r ON r.task_id=t.id AND r.external_id=t.external_id
    JOIN ${p}acp_retirement_configs c ON c.task_id=r.task_id
    JOIN ${p}${pg?'task_workspaces':'session_nodes'} w ON w.task_id=t.id AND w.workspace=r.workspace
    WHERE t.tenant=${arg(1)} AND t.actor=${arg(2)} AND t.id=${arg(3)} AND r.workspace=${arg(4)}
      AND c.revision=${arg(5)} AND t.driver_id='local-acp' AND t.state='failed' AND NOT t.cancel_pending
      AND t.channel='web' AND t.installation='runtime' AND t.thread='direct'
      ${pg?'':"AND w.parent_id IS NULL AND w.root_id=t.id AND w.mode='direct'"}
      AND NOT EXISTS(SELECT 1 FROM ${p}acp_rate_limits l WHERE l.task_id=t.id)
      AND NOT EXISTS(SELECT 1 FROM ${p}handoffs h WHERE h.source_id=t.id OR h.successor_id=t.id)
      AND NOT EXISTS(SELECT 1 FROM ${p}acp_selections s WHERE s.task_id=t.id AND NOT EXISTS
        (SELECT 1 FROM ${p}acp_prompt_permits v WHERE v.task_id=t.id AND v.claim_id=s.claim_id))`;
}

export function projectFailedAcpAttempt(row:Record<string,unknown>|undefined):FailedAcpAttempt|undefined{
  if(!row||typeof row.status!=='string'||typeof row.summary!=='string')return;
  const {tenant,owner,workspace,configurationRevision,taskId,externalId,retirementId,approvalId,actionDigest}=row;
  if(typeof tenant!=='string'||typeof owner!=='string'||typeof workspace!=='string'||typeof configurationRevision!=='string'||
    typeof taskId!=='string'||typeof externalId!=='string'||typeof retirementId!=='string'||typeof approvalId!=='string'||
    typeof actionDigest!=='string'||!uuid.test(taskId)||!id.test(externalId)||!uuid.test(retirementId)||!uuid.test(approvalId)||
    !revision.test(actionDigest)||!revision.test(configurationRevision))return;
  try{
    const final=RemoteStatus.safeParse(JSON.parse(row.status));
    if(!final.success||final.data.state!=='failed'||final.data.summary!==row.summary)return;
  }catch{return;}
  // Do not expose the prompt, account or failure text. A caller must not infer a cause.
  return Object.freeze({tenant,owner,workspace,configurationRevision,taskId,externalId,retirementId,approvalId,actionDigest});
}
