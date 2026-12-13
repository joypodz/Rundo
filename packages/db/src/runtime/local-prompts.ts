import type {DatabaseSync} from 'node:sqlite';
import {matchesRegistration,type LocalRegistration} from '@rundo/core';
import type {Principal,AgentChoice} from '@rundo/protocol';
import {acpRefusalSummary,type AcpRefusal} from '@rundo/protocol/execution';
import type {AcpEnrollment} from './acp-selection.ts';

/** A separate table keeps the task ABI compatible. No backfill of inferred approvals.
 * permit is visible only inside the worker's BEGIN IMMEDIATE. It also fences old workers.
 * A committed spend and a lost acknowledgement are never grounds for a second prompt. */
export const localPromptMigration=`
CREATE TABLE IF NOT EXISTS runtime_local_prompts(
  task_id TEXT PRIMARY KEY REFERENCES runtime_tasks(id) ON DELETE CASCADE,
  workspace TEXT NOT NULL,revision TEXT NOT NULL CHECK(length(revision)=64),
  permit INTEGER NOT NULL DEFAULT 0 CHECK(permit IN(0,1)),
  spent INTEGER NOT NULL DEFAULT 0 CHECK(spent IN(0,1))
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS runtime_agent_targets(
  task_id TEXT PRIMARY KEY REFERENCES runtime_local_prompts(task_id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,label TEXT NOT NULL
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS runtime_local_prompt_gate BEFORE UPDATE OF state ON runtime_tasks
WHEN OLD.state='queued' AND NEW.state='submitting'
 AND EXISTS(SELECT 1 FROM runtime_local_prompts p WHERE p.task_id=OLD.id AND (p.permit=0 OR p.spent<>0))
BEGIN SELECT RAISE(IGNORE); END;`;
type Profile=AgentChoice&Readonly<{label:string;current():boolean}>;
// A temporary pause prevents launches but does not revoke the identity that an owner may review.
export type PromptHost=LocalRegistration&Readonly<{current():boolean;registered?():boolean;profiles?:readonly Profile[]}>;
type Pin=Readonly<AcpEnrollment&{spent:number;agentId:string|null;label:string|null}>;
export function localPrompts(db:DatabaseSync,registration?:PromptHost){
  const profiles=Object.freeze((registration?.profiles??[]).map(p=>Object.freeze({...p})));
  const host=registration&&Object.freeze({...registration,profiles});
  if(host&&(!host.actor||!host.tenant||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(host.workspace)||
    !/^[a-f0-9]{64}$/.test(host.configurationRevision)))throw Error('本机启动登记无效');
  const find=db.prepare(`SELECT p.workspace,p.revision AS configurationRevision,p.spent,a.agent_id AS agentId,a.label
    FROM runtime_local_prompts p LEFT JOIN runtime_agent_targets a ON a.task_id=p.task_id WHERE p.task_id=?`);
  const get=(id:string)=>find.get(id) as Pin|undefined;
  function enrolled(pin:Pin){
    if(!host)return;
    if(pin.agentId===null)return host;
    const target=profiles.find(p=>p.id===pin.agentId&&p.revision===pin.configurationRevision&&p.label===pin.label);
    return target&&target.current()?{...host,configurationRevision:target.revision}:undefined;
  }
  function profile(choice:AgentChoice){
    const match=profiles.find(p=>p.id===choice.id&&p.revision===choice.revision);
    if(!match?.current())throw Error('未确认所选执行器');
    return match;
  }
  return {
    host,get,profile,
    availableRevisions:()=>profiles.filter(p=>p.current()).map(p=>p.revision),
    seal(who:Principal,id:string,workspace:string,choice?:AgentChoice){
      const pick=choice&&profile(choice);
      if(!host)return;
      if(host.actor!==who.actor||host.tenant!==who.tenant||workspace!==host.workspace)throw Error('任务登记不匹配');
      db.prepare('INSERT INTO runtime_local_prompts(task_id,workspace,revision) VALUES(?,?,?)')
        .run(id,workspace,pick?.revision??host.configurationRevision);
      if(pick)db.prepare('INSERT INTO runtime_agent_targets(task_id,agent_id,label) VALUES(?,?,?)').run(id,pick.id,pick.label);
    },
    matches(who:Principal,pin:Pin|undefined,actual?:AcpEnrollment){
      return !!pin&&matchesRegistration({...who,...pin},enrolled(pin))&&(!actual||actual.workspace===pin.workspace&&
        actual.configurationRevision===pin.configurationRevision);
    },
    allowClaim(id:string,permitted:boolean){
      db.prepare('UPDATE runtime_local_prompts SET permit=? WHERE task_id=?').run(Number(permitted),id);
    },
    spend(id:string){
      return db.prepare('UPDATE runtime_local_prompts SET spent=1 WHERE task_id=? AND spent=0 AND permit=0')
        .run(id).changes===1;
    },
    // A pre-send failure can be settled even if authorization is still live. Errors after a
    // spend, handoffs and explicit-selection tickets cannot be closed by this path.
    refuse(who:Principal,id:string,gate:string,digest:string,reason?:AcpRefusal){
      return db.prepare(`UPDATE runtime_tasks SET state=CASE WHEN cancel_pending=1 THEN 'cancelled' ELSE 'failed' END,
        summary=CASE WHEN cancel_pending=1 THEN NULL ELSE ? END,retry_at=0
        WHERE id=? AND tenant=? AND actor=? AND driver_id='local-acp' AND state='submitting' AND external_id IS NULL
        AND EXISTS(SELECT 1 FROM runtime_local_prompts p WHERE p.task_id=runtime_tasks.id AND p.spent=0)
        AND EXISTS(SELECT 1 FROM runtime_approvals a WHERE a.task_id=runtime_tasks.id AND a.id=? AND a.action_digest=? AND a.state='approved')
        AND NOT EXISTS(SELECT 1 FROM runtime_acp_selections s WHERE s.task_id=runtime_tasks.id)
        AND NOT EXISTS(SELECT 1 FROM runtime_handoffs h WHERE h.successor_id=runtime_tasks.id)`)
        .run(acpRefusalSummary(reason),id,who.tenant,who.actor,gate,digest).changes===1;
    }
  };
}
