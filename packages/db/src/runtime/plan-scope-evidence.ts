import type {DatabaseSync} from 'node:sqlite';
import {RemoteStatus} from '@rundo/protocol/execution';
import type {Principal} from '@rundo/protocol';

type Plan={revision:number;digest:string;steps:ReadonlyArray<{id:string;text:string;enabled:boolean}>};
const windowMs=15*60_000;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const handle=/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,127}$/;

/** Narrow evidence for a *read-only* UI hint, not admission for a handoff.
 * Accept only a fully settled, single-level tree consisting exactly of the confirmed plan.
 * A step ID (the inbound message ID), never a similar title or a nearby session, links each child.
 */
export function planScopeEvidence(db:DatabaseSync,who:Principal,id:string,workspace:string,revision:string,plan:Plan,
  clock:number,approvalMatches:(id:string,text:string,approval:string,parent:string|null,digest:string,expiresAt:number)=>boolean):boolean{
  const enabled=plan.steps.filter(s=>s.enabled);
  if(enabled.length<2||!Number.isSafeInteger(clock)||!(/^[0-9a-f]{64}$/).test(revision))return false;
  // Older/standalone ledgers without the optional follow-up store cannot prove an empty inbox.
  if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='runtime_followups'").get())return false;
  const rows=db.prepare(`WITH evidence AS (
      SELECT n.* FROM runtime_session_nodes n WHERE n.root_id=$id OR n.parent_id=$id
    ), marker AS (
      SELECT m.task_id FROM runtime_plan_scope_reviews m JOIN runtime_plan_drafts p ON p.task_id=m.task_id
        AND p.state='confirmed' AND m.revision=p.revision AND m.plan_digest=p.digest
      WHERE m.task_id=$id AND m.tenant=$tenant AND m.actor=$owner AND m.workspace=$workspace
        AND p.revision=$planVersion AND p.digest=$planDigest
    )
    SELECT t.id,t.message_id,t.text,t.summary,t.state,t.external_id,n.depth,n.parent_id,n.root_id,n.mode,n.workspace,t.thread,
      a.id AS gate,a.action_digest,a.expires_at,f.status,r.receipt_id,r.session_id,ended.at AS ended,started.at AS started,
      MAX(c.watermark,$now,CAST(unixepoch('subsec')*1000 AS INTEGER)) AS now
    FROM marker CROSS JOIN evidence n JOIN runtime_tasks t ON t.id=n.task_id AND t.tenant=$tenant AND t.actor=$owner
      AND t.driver_id='local-acp' AND t.channel='web' AND t.installation='runtime' AND NOT t.cancel_pending
      JOIN runtime_approvals a ON a.task_id=t.id AND a.state='approved'
      JOIN runtime_final_receipts f ON f.task_id=t.id AND f.external_id=t.external_id
      JOIN runtime_acp_retirements r ON r.task_id=t.id AND r.external_id=t.external_id AND r.workspace=n.workspace
      JOIN runtime_acp_retirement_configs cfg ON cfg.task_id=t.id AND cfg.revision=$revision
      JOIN runtime_timeline started ON started.task_id=t.id AND started.kind='task' AND started.state='running'
      JOIN runtime_timeline ended ON ended.task_id=t.id AND ended.kind='task' AND ended.state=t.state
      JOIN runtime_clock c ON c.singleton=1
    WHERE (SELECT COUNT(*) FROM evidence)=$size
      AND NOT EXISTS (SELECT 1 FROM runtime_tasks peer LEFT JOIN runtime_session_nodes scope ON scope.task_id=peer.id
        WHERE peer.tenant=$tenant AND peer.actor=$owner AND (scope.workspace=$workspace OR scope.workspace IS NULL)
          AND peer.state IN ('queued','submitting','running','cancel_requested'))
      AND NOT EXISTS (SELECT 1 FROM runtime_followups f JOIN evidence e ON e.task_id=f.task_id
        WHERE f.state NOT IN ('expired','rejected','inserted','limit_reached'))
      AND NOT EXISTS (SELECT 1 FROM runtime_feishu_reviews f JOIN evidence e ON e.task_id=f.task_id WHERE f.body IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM runtime_acp_rate_limits l JOIN evidence e ON e.task_id=l.task_id)
      AND NOT EXISTS (SELECT 1 FROM runtime_acp_retry_links l JOIN evidence e ON e.task_id=l.source_id OR e.task_id=l.retry_id)
      AND NOT EXISTS (SELECT 1 FROM runtime_handoffs h JOIN evidence e ON e.task_id=h.source_id OR e.task_id=h.successor_id)
    LIMIT 10`).all({id,workspace,revision,tenant:who.tenant,owner:who.actor,planVersion:plan.revision,
      planDigest:plan.digest,now:clock,size:enabled.length+1});
  const root=rows.find(r=>r.id===id);
  if(!root||rows.length!==enabled.length+1||root.state!=='failed'||root.depth!==0||root.parent_id!==null||root.thread!=='direct')return false;
  const pending=new Map(enabled.map(s=>[s.id,s.text]));
  for(const key of ['external_id','session_id','gate','receipt_id','action_digest'])
    if(new Set(rows.map(r=>r[key])).size!==rows.length)return false;
  for(const r of rows){
    if(typeof r.id!=='string'||!uuid.test(r.id)||r.mode!=='orchestrate'||r.workspace!==workspace||r.root_id!==id||
      typeof r.gate!=='string'||!uuid.test(r.gate)||typeof r.receipt_id!=='string'||!uuid.test(r.receipt_id)||
      typeof r.external_id!=='string'||!handle.test(r.external_id)||typeof r.session_id!=='string'||!handle.test(r.session_id)||
      typeof r.text!=='string'||typeof r.status!=='string'||typeof r.action_digest!=='string'||
      typeof r.expires_at!=='number'||!approvalMatches(r.id,r.text,r.gate,r.id===id?null:id,r.action_digest,r.expires_at))return false;
    if(r!==root){
      if(r.depth!==1||r.parent_id!==id||r.thread!==id||typeof r.message_id!=='string'||
        pending.get(r.message_id)!==r.text||!pending.delete(r.message_id))return false;
    }
    const {started,ended,now}=r;
    if(typeof started!=='number'||typeof ended!=='number'||typeof now!=='number'||typeof root.ended!=='number'||
      typeof root.started!=='number'||![started,ended,now].every(Number.isSafeInteger)||
      started<root.started||started>ended||ended>root.ended||ended>now||ended<=now-windowMs)return false;
    try{
      const result=RemoteStatus.safeParse(JSON.parse(r.status));
      if(!result.success||result.data.state!=='failed'&&result.data.state!=='succeeded'||
        result.data.state!==r.state||result.data.summary!==r.summary)return false;
    }catch{return false;}
  }
  return pending.size===0;
}
