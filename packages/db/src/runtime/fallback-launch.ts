import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {Principal} from '@rundo/protocol';
import type {RateLimitFallbackIntentV1} from '@rundo/core';

type State='armed'|'assigned'|'spent'|'revoked';
type Row={primary_id:string;tenant:string;actor:string;recipe:string;digest:string;approved_at:number;state:State;successor:string|null;prompt_spent:number};
export const fallbackLaunchDigest=(recipeDigest:string)=>createHash('sha256').update('rundo/explicit-one-fallback/v1:'+recipeDigest).digest('hex');
export type FallbackRegistrationCheck=(who:Principal,recipe:RateLimitFallbackIntentV1)=>boolean;
export function sqliteFallbackLaunches(db:DatabaseSync,current:FallbackRegistrationCheck){
  db.exec(`CREATE TABLE IF NOT EXISTS runtime_fallback_launches(
    primary_id TEXT PRIMARY KEY REFERENCES runtime_tasks(id),tenant TEXT NOT NULL,actor TEXT NOT NULL,
    recipe TEXT NOT NULL,digest TEXT NOT NULL UNIQUE,approved_at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('armed','assigned','spent','revoked')),
    successor TEXT UNIQUE REFERENCES runtime_tasks(id),permit INTEGER NOT NULL DEFAULT 0 CHECK(permit IN(0,1)),
    prompt_spent INTEGER NOT NULL DEFAULT 0 CHECK(prompt_spent IN(0,1))
  ) WITHOUT ROWID;
  CREATE TRIGGER IF NOT EXISTS runtime_fallback_protected_start BEFORE UPDATE OF state ON runtime_tasks
    WHEN OLD.state='queued' AND NEW.state='submitting' AND EXISTS(SELECT 1 FROM runtime_fallback_launches
      WHERE successor=OLD.id AND (state<>'assigned' OR permit<>1))
    BEGIN SELECT RAISE(IGNORE); END;
  CREATE TRIGGER IF NOT EXISTS runtime_fallback_protected_admit BEFORE UPDATE OF admitted ON runtime_handoff_launch_claims
    WHEN NEW.admitted=1 AND EXISTS(SELECT 1 FROM runtime_fallback_launches
      WHERE successor=OLD.successor_id AND (state<>'assigned' OR permit<>1))
    BEGIN SELECT RAISE(IGNORE); END;`);
  const one=(who:Principal,id:string,which:'primary_id'|'successor')=>db.prepare(`SELECT * FROM runtime_fallback_launches
    WHERE tenant=? AND actor=? AND ${which}=?`).get(who.tenant,who.actor,id) as Row|undefined;
  const intent=(r:Row)=>JSON.parse(r.recipe) as RateLimitFallbackIntentV1;
  const source=(who:Principal,id:string)=>db.prepare(`SELECT n.workspace,a.id AS approvalId,a.action_digest AS actionDigest,
    a.expires_at AS expiresAt,a.state AS approvalState,t.state,t.cancel_pending AS cancelled FROM runtime_tasks t
    JOIN runtime_session_nodes n ON n.task_id=t.id AND n.root_id=t.id AND n.parent_id IS NULL AND n.mode='direct' AND n.depth=0
    JOIN runtime_approvals a ON a.task_id=t.id WHERE t.tenant=? AND t.actor=? AND t.id=?
    AND t.driver_id='local-acp' AND t.channel='web' AND t.installation='runtime' AND t.thread='direct'
    AND NOT EXISTS(SELECT 1 FROM runtime_acp_selections WHERE task_id=t.id)
    AND NOT EXISTS(SELECT 1 FROM runtime_acp_retry_links WHERE source_id=t.id OR retry_id=t.id)
    AND NOT EXISTS(SELECT 1 FROM runtime_handoffs WHERE successor_id=t.id)`).get(who.tenant,who.actor,id) as
      {workspace:string;approvalId:string;actionDigest:string;expiresAt:number;approvalState:string;state:string;cancelled:number}|undefined;
  const quiet=(id:string)=>!db.prepare('SELECT 1 FROM runtime_session_nodes WHERE parent_id=? LIMIT 1').get(id)&&
    !db.prepare('SELECT 1 FROM runtime_followups WHERE task_id=? LIMIT 1').get(id);
  return {one,intent,source,quiet,current,
    receipt(who:Principal,id:string){const r=one(who,id,'primary_id');
      return r&&{state:r.state,digest:r.digest,...(r.successor?{successorId:r.successor}:{})};},
    record(who:Principal,i:RateLimitFallbackIntentV1,digest:string,now:number){
      db.prepare("INSERT INTO runtime_fallback_launches(primary_id,tenant,actor,recipe,digest,approved_at,state) VALUES(?,?,?,?,?,?,'armed')")
        .run(i.sourceTaskId,who.tenant,who.actor,JSON.stringify(i),digest,now);},
    allowAssigned(who:Principal,id:string,now:number,stage:'assigned'|'spent'){
      const r=one(who,id,'successor');
      if(!r)return false;
      const i=intent(r),s=source(who,r.primary_id);
      // The original gate, scope and registration remain authoritative until the actual prompt.
      return r.state===stage&&r.prompt_spent===0&&s?.state==='failed'&&s.cancelled===0&&s.approvalState==='approved'&&
        s.approvalId===i.sourceApprovalId&&s.actionDigest===i.sourceActionDigest&&s.workspace===i.workspace&&
        s.expiresAt===i.expiresAt&&now<i.expiresAt&&quiet(i.sourceTaskId)&&current(who,i);
    }
  };
}
