import type {DatabaseSync} from 'node:sqlite';
import type {Principal} from '@rundo/protocol';
import type {RateLimitFallbackIntentV1} from '@rundo/core';

/** Opt-in record-only schema. These rows may never be interpreted as live launch grants. */
export function sqliteFallbackConsentRecords(db:DatabaseSync){
  db.exec(`CREATE TABLE IF NOT EXISTS runtime_fallback_consent_records(
    task_id TEXT PRIMARY KEY REFERENCES runtime_tasks(id),tenant TEXT NOT NULL,actor TEXT NOT NULL,
    approval_id TEXT NOT NULL UNIQUE REFERENCES runtime_approvals(id),digest TEXT NOT NULL,recipe TEXT NOT NULL,
    recorded_at INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN ('recorded','revoked')),
    purpose TEXT NOT NULL CHECK(purpose='record-only/v1')
  ) WITHOUT ROWID;`);
  const source=db.prepare(`SELECT n.workspace,a.id AS approvalId,a.action_digest AS actionDigest,a.expires_at AS expiresAt,
      a.state AS approvalState,t.state,t.cancel_pending AS cancelled
    FROM runtime_tasks t JOIN runtime_session_nodes n ON n.task_id=t.id AND n.root_id=t.id AND n.parent_id IS NULL AND n.depth=0 AND n.mode='direct'
      JOIN runtime_approvals a ON a.task_id=t.id
    WHERE t.tenant=? AND t.actor=? AND t.id=? AND t.driver_id='local-acp' AND t.channel='web' AND t.installation='runtime' AND t.thread='direct'
      AND NOT EXISTS(SELECT 1 FROM runtime_acp_selections m WHERE m.task_id=t.id)
      AND NOT EXISTS(SELECT 1 FROM runtime_acp_retry_links l WHERE l.source_id=t.id OR l.retry_id=t.id)
      AND NOT EXISTS(SELECT 1 FROM runtime_handoffs h WHERE h.source_id=t.id OR h.successor_id=t.id)`);
  const receipt=db.prepare('SELECT digest,state FROM runtime_fallback_consent_records WHERE tenant=? AND actor=? AND task_id=?');
  return {
    source(who:Principal,id:string){return source.get(who.tenant,who.actor,id) as
      {workspace:string;approvalId:string;actionDigest:string;expiresAt:number;approvalState:string;state:string;cancelled:number}|undefined;},
    receipt(who:Principal,id:string){return receipt.get(who.tenant,who.actor,id) as {digest:string;state:'recorded'|'revoked'}|undefined;},
    record(who:Principal,intent:RateLimitFallbackIntentV1,digest:string,now:number){
      db.prepare("INSERT INTO runtime_fallback_consent_records VALUES(?,?,?,?,?,?,?,'recorded','record-only/v1')")
        .run(intent.sourceTaskId,who.tenant,who.actor,intent.sourceApprovalId,digest,JSON.stringify(intent),now);
    },
    revoke(who:Principal,id:string,digest:string){db.prepare(`UPDATE runtime_fallback_consent_records SET state='revoked'
      WHERE tenant=? AND actor=? AND task_id=? AND digest=? AND state='recorded'`).run(who.tenant,who.actor,id,digest);}
  };
}
