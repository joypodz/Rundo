import {createHash} from 'node:crypto';
import {AcpSelectionV1} from '@rundo/protocol/acp-selection';
import type {Inbound,Principal} from '@rundo/protocol';

export type AcpEnrollment=Readonly<{workspace:string;configurationRevision:string}>;
type AcpStartPin=Readonly<{selection:AcpSelectionV1;approvalId:string;actionDigest:string;expiresAt:number}>;
export type AcpStartClaim=AcpStartPin&Readonly<{claimId:string}>;
const invalid=()=>Error('模型选择与本次启动审批不匹配');
export function acpSelectionMigration(p:'runtime_'|'rundo_runtime_'){
  // Keep existing/default tasks untouched. Only explicitly selected models get a row.
  return `CREATE TABLE IF NOT EXISTS ${p}acp_selections(
    task_id TEXT PRIMARY KEY REFERENCES ${p}tasks(id) ON DELETE CASCADE, revision TEXT NOT NULL CHECK(length(revision)=64), binding TEXT NOT NULL,claim_id TEXT UNIQUE
  );
  CREATE TABLE IF NOT EXISTS ${p}acp_prompt_permits(
    task_id TEXT PRIMARY KEY REFERENCES ${p}acp_selections(task_id) ON DELETE CASCADE,claim_id TEXT NOT NULL UNIQUE
  );`;
}
export function directLocalAcp(driver:string,event:Pick<Inbound,'channel'|'installation'|'thread'>){
  return driver==='local-acp'&&event.channel==='web'&&event.installation==='runtime'&&event.thread==='direct';
}
export function sealAcpSelection(raw:unknown,driver:string,event:Inbound,mode:string){
  if(raw===undefined)return;
  if(!directLocalAcp(driver,event)||mode!=='direct')throw invalid();
  const result=AcpSelectionV1.safeParse(raw);
  if(!result.success)throw invalid();
  return {json:JSON.stringify(result.data),revision:result.data.configurationRevision};
}
export function explicitStartDigest(who:Principal,id:string,text:string,workspace:string,approvalId:string,expiresAt:number,binding:string){
  return createHash('sha256').update(JSON.stringify(['rundo/acp-selected-start/v1',who.tenant,who.actor,id,
    'local-acp','web','runtime','direct',workspace,text,approvalId,expiresAt,binding])).digest('hex');
}
export function readSelectedClaim(who:Principal,task:{id:string;driverId:string;text:string;channel:Inbound['channel'];
  installation:string;thread:string;approval?:{id:string;actionDigest:string;expiresAt:number}},workspace:unknown,raw:unknown,revision:unknown):AcpStartPin{
  if(typeof raw!=='string'||raw.length>2048||typeof workspace!=='string'||!task.approval||!directLocalAcp(task.driverId,task))throw invalid();
  let selection:AcpSelectionV1;
  try{selection=AcpSelectionV1.parse(JSON.parse(raw));}catch{throw invalid();}
  const gate=task.approval;
  if(revision!==selection.configurationRevision||raw!==JSON.stringify(selection)||gate.actionDigest!==explicitStartDigest(who,task.id,task.text,workspace,gate.id,gate.expiresAt,raw))throw invalid();
  return Object.freeze({selection,approvalId:gate.id,actionDigest:gate.actionDigest,expiresAt:gate.expiresAt});
}

// Generic runners only see default tasks. A stale model-specific enrollment must not
// occupy every slot in a limited pump batch and starve ordinary work.
export function runnableAcpSelectionSql(p:'runtime_'|'rundo_runtime_'){
  const pg=p==='rundo_runtime_',scope=pg?'task_workspaces':'session_nodes';
  const [revision,workspace]=pg?['$9','$10']:['?','?'];
  return `NOT EXISTS(SELECT 1 FROM ${p}acp_selections s WHERE s.task_id=t.id AND NOT EXISTS(
    SELECT 1 FROM ${p}${scope} w WHERE w.task_id=s.task_id AND s.revision=${revision} AND w.workspace=${workspace}))`;
}

// A lost start acknowledgement is ambiguous. Do not attach an ordinary lookup result
// (or consume a second approval); only the holder of the original claim can bind its handle.
export function noUnattachedAcpSelectionSql(p:'runtime_'|'rundo_runtime_',task:string){
  return `(${task}.external_id IS NOT NULL OR NOT EXISTS(SELECT 1 FROM ${p}acp_selections s WHERE s.task_id=${task}.id))`;
}

// Pre-prompt authentication refusal is not a terminal provider receipt. An ordinary
// attempt cannot close a selected or handoff task; a selected claim cannot close an
// attempt whose prompt permit may already have been used.
export function unsentAcpLoginSql(p:'runtime_'|'rundo_runtime_'){
  const pg=p==='rundo_runtime_',t=p+'tasks';
  const [tenant,actor,id,gate,digest,claim,summary]=pg?
    ['$1','$2','$3','$4','$5','$6::text','$7']:[':tenant',':actor',':id',':gate',':digest',':claim',':summary'];
  return `UPDATE ${t} SET state=CASE WHEN cancel_pending THEN 'cancelled' ELSE 'failed' END,
    summary=CASE WHEN cancel_pending THEN NULL ELSE ${summary} END,retry_at=0
    WHERE tenant=${tenant} AND actor=${actor} AND id=${id} AND driver_id='local-acp'
    AND state='submitting' AND external_id IS NULL
    AND EXISTS(SELECT 1 FROM ${p}approvals a WHERE a.task_id=${t}.id AND a.id=${gate}
      AND a.action_digest=${digest} AND a.state='approved')
    AND NOT EXISTS(SELECT 1 FROM ${p}handoffs h WHERE h.successor_id=${t}.id)
    AND ((${claim} IS NULL AND NOT EXISTS(SELECT 1 FROM ${p}acp_selections s WHERE s.task_id=${t}.id))
      OR EXISTS(SELECT 1 FROM ${p}acp_selections s WHERE s.task_id=${t}.id AND s.claim_id=${claim}))
    AND NOT EXISTS(SELECT 1 FROM ${p}acp_prompt_permits a WHERE a.task_id=${t}.id)`;
}
