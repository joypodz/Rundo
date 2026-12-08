import type {DatabaseSync} from 'node:sqlite';
import type {Principal} from '../../../../../apps/server/test-dependencies.ts';

export const mockActiveTask=`t.driver_id='preview-mock' AND t.cancel_pending=0
  AND t.state IN ('queued','submitting','running') AND t.channel IN ('cli','web','vscode')`;
const approvedTask="AND NOT EXISTS(SELECT 1 FROM approvals a WHERE a.task_id=t.id AND a.state<>'approved')";
export const mockProvisionLeaseTask=`AND EXISTS(SELECT 1 FROM tasks t
  WHERE t.tenant=l.tenant AND t.actor=l.actor AND t.id=l.task_id AND ${mockActiveTask} ${approvedTask})`;

export function mockTaskCanHoldLease(db:DatabaseSync,who:Principal,taskId:string,forProvision=false){
  return Boolean(db.prepare(`SELECT 1 FROM tasks t WHERE t.tenant=? AND t.actor=? AND t.id=?
    AND ${mockActiveTask} ${forProvision?approvedTask:''}`).get(who.tenant,who.actor,taskId));
}
