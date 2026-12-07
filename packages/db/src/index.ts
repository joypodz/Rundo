import { DatabaseSync } from 'node:sqlite';
import { createHash,randomUUID } from 'node:crypto';
import type { Inbound,Principal,RemoteStatus,RunState } from '@rundo/protocol';

export class Conflict extends Error {}
export interface Task {
  id:string; tenant:string; actor:string; channel:Inbound['channel']; installation:string; thread:string;
  text:string; driverId:string; state:RunState; externalId:string|null; cancelPending:number; summary:string|null;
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
      CREATE TABLE IF NOT EXISTS outbox(
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), kind TEXT NOT NULL,
        state TEXT NOT NULL
      );
    `);
  }
  close(){this.db.close();}
  private tx<T>(op:()=>T){
    this.db.exec('BEGIN IMMEDIATE');
    try{const result=op();this.db.exec('COMMIT');return result;}
    catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  get(who:Principal,id:string){
    return this.db.prepare(`SELECT ${columns} FROM tasks WHERE id=? AND tenant=? AND actor=?`)
      .get(id,who.tenant,who.actor) as unknown as Task|undefined;
  }
  receive(who:Principal,event:Inbound,driverId:string){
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
      this.db.prepare('INSERT INTO outbox VALUES(?,?,?,?)').run(id+':accepted',id,'accepted','queued');
      return {task:this.get(who,id)!,duplicate:false};
    });
  }
  begin(who:Principal,id:string){
    return this.db.prepare("UPDATE tasks SET state='submitting' WHERE id=? AND tenant=? AND actor=? AND state='queued'")
      .run(id,who.tenant,who.actor).changes===1;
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
      if(task?.state==='cancelled')this.terminal(id,'cancelled');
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
    return this.db.prepare("SELECT id,tenant,actor FROM tasks WHERE id>? AND state IN ('queued','submitting','running','cancel_requested') ORDER BY id LIMIT 25")
      .all(after) as unknown as Array<{id:string;tenant:string;actor:string}>;
  }
  receipts(who:Principal,kind:'terminal'|'accepted'='terminal'){
    return this.db.prepare(`SELECT o.id,o.state,t.channel,t.installation,t.thread FROM outbox o
      JOIN tasks t ON t.id=o.task_id WHERE t.tenant=? AND t.actor=? AND o.kind=? ORDER BY o.rowid`).all(who.tenant,who.actor,kind);
  }
}
