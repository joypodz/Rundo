import { DatabaseSync } from 'node:sqlite';
import { createHash,randomUUID } from 'node:crypto';
import type { ApprovalDecision,Inbound,Principal,RemoteStatus,RunState } from '@rundo/protocol';

export class Conflict extends Error {}
export interface Approval {
  id:string; action:'start'; actionDigest:string; expiresAt:number;
  state:'pending'|'approved'|'rejected'|'expired'|'withdrawn';
}
export interface Task {
  id:string; tenant:string; actor:string; channel:Inbound['channel']; installation:string; thread:string;
  text:string; driverId:string; state:RunState; externalId:string|null; cancelPending:number; summary:string|null; approval?:Approval;
}
const columns='id,tenant,actor,channel,installation,thread,text,driver_id AS driverId,state,external_id AS externalId,cancel_pending AS cancelPending,summary';

export class Ledger {
  private readonly db:DatabaseSync;
  constructor(path:string){
    this.db=new DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS tasks(
        id TEXT PRIMARY KEY, tenant TEXT NOT NULL, actor TEXT NOT NULL, channel TEXT NOT NULL,
        installation TEXT NOT NULL, thread TEXT NOT NULL, message_id TEXT NOT NULL, text TEXT NOT NULL,
        digest TEXT NOT NULL, driver_id TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN
          ('queued','submitting','running','cancel_requested','succeeded','failed','cancelled')),
        external_id TEXT, cancel_pending INTEGER NOT NULL DEFAULT 0, summary TEXT,
        UNIQUE(tenant,channel,installation,thread,message_id)
      );
      CREATE TABLE IF NOT EXISTS approvals(
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id), action_digest TEXT NOT NULL,
        expires_at INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected','expired','withdrawn')),
        decided_at INTEGER, decided_by TEXT
      );
      CREATE TABLE IF NOT EXISTS outbox(
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), kind TEXT NOT NULL,
        state TEXT NOT NULL
      );
    `);
  }
  close(){this.db.close();}
  // Hold the writer lock over dedupe and state changes so concurrent intake cannot both win.
  private tx<T>(op:()=>T){
    this.db.exec('BEGIN IMMEDIATE');
    try{const result=op();this.db.exec('COMMIT');return result;}
    catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  get(who:Principal,id:string){
    const task=this.db.prepare(`SELECT ${columns} FROM tasks WHERE id=? AND tenant=? AND actor=?`)
      .get(id,who.tenant,who.actor) as unknown as Task|undefined;
    if(!task)return undefined;
    const approval=this.db.prepare("SELECT id,'start' AS action, action_digest AS actionDigest,expires_at AS expiresAt,state FROM approvals WHERE task_id=?")
      .get(id) as unknown as Approval|undefined;
    return approval?{...task,approval}:task;
  }
  receive(who:Principal,event:Inbound,driverId:string,approvalTtlMs?:number){
    const {channel,installation,thread,messageId,text}=event;
    const digest=createHash('sha256').update(JSON.stringify([who.actor,text])).digest('hex');
    return this.tx(()=>{
      const prior=this.db.prepare('SELECT id,digest FROM tasks WHERE tenant=? AND channel=? AND installation=? AND thread=? AND message_id=?')
        .get(who.tenant,channel,installation,thread,messageId);
      if(prior){
        if(prior.digest!==digest)throw new Conflict('消息标识已用于不同请求');
        return {task:this.get(who,String(prior.id))!,duplicate:true};
      }
      const id=randomUUID();
      this.db.prepare(`INSERT INTO tasks(id,tenant,actor,channel,installation,thread,message_id,text,digest,driver_id,state)
        VALUES(?,?,?,?,?,?,?,?,?,?,'queued')`).run(id,who.tenant,who.actor,channel,installation,thread,messageId,text,digest,driverId);
      if(approvalTtlMs!==undefined){
        const actionDigest=createHash('sha256').update(JSON.stringify(['start',who.tenant,who.actor,id,driverId,text])).digest('hex');
        this.db.prepare("INSERT INTO approvals(id,task_id,action_digest,expires_at,state) VALUES(?,?,?,?,'pending')")
          .run(randomUUID(),id,actionDigest,Date.now()+approvalTtlMs);
      }
      // The receipt must survive the same commit as the task; returning a task ID is the ack.
      this.db.prepare('INSERT INTO outbox VALUES(?,?,?,?)').run(id+':accepted',id,'accepted','queued');
      return {task:this.get(who,id)!,duplicate:false};
    });
  }
  // The database is the final approval gate, including concurrent worker ticks.
  begin(who:Principal,id:string){
    return this.db.prepare(`UPDATE tasks SET state='submitting' WHERE id=? AND tenant=? AND actor=? AND state='queued'
      AND NOT EXISTS(SELECT 1 FROM approvals WHERE task_id=tasks.id AND state<>'approved')`)
      .run(id,who.tenant,who.actor).changes===1;
  }
  private closeGate(id:string,state:'rejected'|'expired',now:number,actor:string|null){
    this.db.prepare("UPDATE approvals SET state=?,decided_at=?,decided_by=? WHERE task_id=? AND state='pending'").run(state,now,actor,id);
    this.db.prepare("UPDATE tasks SET state='cancelled' WHERE id=? AND state='queued'").run(id);
    this.terminal(id,'cancelled');
  }
  expireApproval(who:Principal,id:string,now=Date.now()){
    return this.tx(()=>{
      const task=this.get(who,id);
      if(task?.state!=='queued'||task.approval?.state!=='pending'||task.approval.expiresAt>now)return false;
      this.closeGate(id,'expired',now,null);
      return true;
    });
  }
  decideApproval(who:Principal,id:string,input:ApprovalDecision){
    const result=this.tx(()=>{
      const task=this.get(who,id);
      if(!task)return undefined;
      const gate=task.approval;
      if(!gate||gate.id!==input.approvalId||gate.actionDigest!==input.actionDigest)throw new Conflict('审批不匹配此任务与动作');
      const selected=input.decision==='approve'?'approved':'rejected';
      if(gate.state===selected)return task;
      if(gate.state==='expired')return 'expired' as const;
      if(gate.state!=='pending'||task.state!=='queued')throw new Conflict('审批已关闭，不能更改');
      const now=Date.now();
      if(gate.expiresAt<=now){this.closeGate(id,'expired',now,null);return 'expired' as const;}
      if(selected==='rejected')this.closeGate(id,selected,now,who.actor);
      else this.db.prepare("UPDATE approvals SET state='approved',decided_at=?,decided_by=? WHERE task_id=?").run(now,who.actor,id);
      return this.get(who,id);
    });
    // Report expiry after COMMIT so the caller’s conflict cannot roll back the cancellation.
    if(result==='expired')throw new Conflict('审批已过期，任务未执行');
    return result;
  }
  attach(who:Principal,id:string,externalId:string){
    this.db.prepare(`UPDATE tasks SET external_id=?,state=CASE WHEN cancel_pending=1 THEN 'cancel_requested' ELSE 'running' END
      WHERE id=? AND tenant=? AND actor=? AND state='submitting'`).run(externalId,id,who.tenant,who.actor);
  }
  flagCancel(who:Principal,id:string){
    return this.tx(()=>{
      this.db.prepare(`UPDATE tasks SET cancel_pending=1,state=CASE WHEN state='queued' THEN 'cancelled'
        WHEN state='running' THEN 'cancel_requested' ELSE state END WHERE id=? AND tenant=? AND actor=?
        AND state IN ('queued','submitting','running','cancel_requested')`).run(id,who.tenant,who.actor);
      const task=this.get(who,id);
      if(task?.state==='cancelled'){
        this.db.prepare("UPDATE approvals SET state='withdrawn',decided_at=?,decided_by=? WHERE task_id=? AND state='pending'")
          .run(Date.now(),who.actor,id);
        this.terminal(id,'cancelled');
      }
      return task;
    });
  }
  finish(who:Principal,id:string,externalId:string,status:Exclude<RemoteStatus,{state:'running'}>){
    return this.tx(()=>{
      const changed=this.db.prepare(`UPDATE tasks SET state=?,summary=? WHERE id=? AND tenant=? AND actor=? AND external_id=?
        AND state IN ('running','cancel_requested')`).run(status.state,'summary' in status?status.summary:null,id,who.tenant,who.actor,externalId).changes;
      if(changed)this.terminal(id,status.state);
    });
  }
  private terminal(id:string,state:RunState){
    this.db.prepare('INSERT OR IGNORE INTO outbox VALUES(?,?,?,?)').run(id+':terminal',id,'terminal',state);
  }
  runnable(after:string){
    return this.db.prepare(`SELECT t.id,t.tenant,t.actor FROM tasks t LEFT JOIN approvals a ON a.task_id=t.id
      WHERE t.id>? AND t.state IN ('queued','submitting','running','cancel_requested')
        AND (a.state IS NULL OR a.state='approved' OR a.expires_at<=?)
      ORDER BY t.id LIMIT 25`).all(after,Date.now()) as unknown as Array<{id:string;tenant:string;actor:string}>;
  }
  receipts(who:Principal,kind:'terminal'|'accepted'='terminal'){
    return this.db.prepare(`SELECT o.id,o.state,t.channel,t.installation,t.thread FROM outbox o
      JOIN tasks t ON t.id=o.task_id WHERE t.tenant=? AND t.actor=? AND o.kind=? ORDER BY o.rowid`).all(who.tenant,who.actor,kind);
  }
}
