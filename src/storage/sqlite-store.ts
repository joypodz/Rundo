import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { routeKey, type FollowupInput, type Incoming, type Result, type Task, type WorkerStore } from '../core/contracts.ts';

export class EventConflictError extends Error {}
export class QueueFullError extends Error {}
export class RetryStateError extends Error {}
export class ApprovalStateError extends Error {}
export class FollowupStateError extends Error {}
export const APPROVAL_TTL_MS = 15 * 60 * 1000;

export class Store implements WorkerStore {
  db: DatabaseSync;
  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY, prompt TEXT NOT NULL, executor TEXT NOT NULL, route TEXT NOT NULL,
        state TEXT NOT NULL, token TEXT, session TEXT, result TEXT, error TEXT,
        cancel_requested INTEGER NOT NULL DEFAULT 0, lease_until INTEGER, created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS task_queue ON tasks(state,created_at);
      CREATE TABLE IF NOT EXISTS inbox (event_key TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks);
      CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, route TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS external_sources (
        task_id TEXT PRIMARY KEY REFERENCES tasks(id), channel TEXT NOT NULL, account TEXT NOT NULL,
        conversation TEXT NOT NULL, thread TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS external_outbox (
        id TEXT PRIMARY KEY REFERENCES outbox(id), task_id TEXT NOT NULL REFERENCES external_sources(task_id),
        task_state TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'ready', attempts INTEGER NOT NULL DEFAULT 0,
        due_at INTEGER NOT NULL, token TEXT, lease_until INTEGER, receipt TEXT
      );
      CREATE INDEX IF NOT EXISTS external_outbox_due ON external_outbox(state,due_at);
      CREATE TABLE IF NOT EXISTS followups (
        route TEXT NOT NULL, event_id TEXT NOT NULL, task_id TEXT NOT NULL REFERENCES tasks(id),
        text TEXT NOT NULL, created_at INTEGER NOT NULL, processed INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(route,event_id)
      );
      CREATE INDEX IF NOT EXISTS followups_task ON followups(task_id);
      CREATE TABLE IF NOT EXISTS approvals (
        task_id TEXT PRIMARY KEY REFERENCES tasks(id), route TEXT NOT NULL, decision TEXT NOT NULL, decided_at INTEGER NOT NULL
      );
    `);
    this.tx(() => {
      if(!this.db.prepare('PRAGMA table_info(tasks)').all().some(c=>c.name==='retry_of')) {
        this.db.exec('ALTER TABLE tasks ADD COLUMN retry_of TEXT REFERENCES tasks(id)');
      }
      this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS tasks_retry_once ON tasks(retry_of) WHERE retry_of IS NOT NULL');
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS task_events (
          id INTEGER PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), state TEXT NOT NULL,
          kind TEXT NOT NULL, occurred_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS task_events_task ON task_events(task_id,id);
        INSERT INTO task_events(task_id,state,kind,occurred_at)
          SELECT t.id,t.state,'checkpoint',CAST(unixepoch('subsec')*1000 AS INTEGER) FROM tasks t
          WHERE NOT EXISTS(SELECT 1 FROM task_events e WHERE e.task_id=t.id);
        CREATE TRIGGER IF NOT EXISTS task_event_on_insert AFTER INSERT ON tasks BEGIN
          INSERT INTO task_events(task_id,state,kind,occurred_at)
          VALUES (NEW.id,NEW.state,'created',NEW.created_at);
        END;
        CREATE TRIGGER IF NOT EXISTS task_event_on_state AFTER UPDATE OF state ON tasks
          WHEN NEW.state<>OLD.state BEGIN
          INSERT INTO task_events(task_id,state,kind,occurred_at)
          VALUES (NEW.id,NEW.state,'transition',CAST(unixepoch('subsec')*1000 AS INTEGER));
        END;
      `);

    });
  }
  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  get(id: string) { return this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id) as unknown as Task | undefined; }
  submit(input: Incoming, executor: string, maxPending?: number, retryOf: string | null = null, approvalRequired = false, externalReply = false) {
    const r = input.route;
    const route = routeKey(r);
    const key = JSON.stringify(externalReply?[r.channel,r.account,input.messageId]:[r.channel,r.account,r.conversation,input.messageId]);
    if(externalReply && (retryOf!==null || approvalRequired))throw new Error('外部接单不接受隐式重试或审批。');
    return this.tx(() => {
      if(retryOf!==null){
        const source=this.get(retryOf);
        if(!source || source.route!==route || source.state!=='failed' || source.prompt!==input.text) {
          throw new RetryStateError('只允许明确失败的原任务重试，待核对的任务不会重跑。');
        }
      }
      const prior = this.db.prepare('SELECT task_id FROM inbox WHERE event_key=?').get(key);
      if (prior) {
        const task = this.get(String(prior.task_id))!;
        if (task.route !== route || task.prompt !== input.text || task.executor !== executor || task.retry_of !== retryOf) {
          throw new EventConflictError('消息 ID 已用于不同的任务');
        }
        return { task, duplicate: true };
      }
      if(retryOf!==null){
        const existing=this.db.prepare('SELECT id FROM tasks WHERE retry_of=?').get(retryOf);
        if(existing){
          const task=this.get(String(existing.id))!;
          if(task.executor!==executor) throw new EventConflictError('此任务已发起重试');
          this.db.prepare('INSERT INTO inbox VALUES (?,?)').run(key,task.id);
          return {task,duplicate:true};
        }
      }
      if (maxPending !== undefined) {
        const count = this.db.prepare("SELECT count(*) AS n FROM tasks WHERE route=? AND state IN ('queued','running','waiting_approval')").get(route);
        if (Number(count?.n) >= maxPending) throw new QueueFullError('演示队列已满，请稍后再试');
      }
      const id = randomUUID();
      this.db.prepare('INSERT INTO tasks (id,prompt,executor,route,state,created_at,retry_of) VALUES (?,?,?,?,?,?,?)')
        .run(id,input.text,executor,route,approvalRequired?'waiting_approval':'queued',Date.now(),retryOf);
      if(approvalRequired)this.db.prepare('INSERT INTO outbox VALUES (?,?,?,?)')
        .run(id+':approval',route,'任务 '+id+' 等待本会话批准。批准前不启动执行器。',Date.now());
      if(externalReply)this.db.prepare('INSERT INTO external_sources VALUES (?,?,?,?,?)')
        .run(id,r.channel,r.account,r.conversation,r.thread);
      this.db.prepare('INSERT INTO inbox VALUES (?,?)').run(key,id);
      return { task: this.get(id)!, duplicate: false };
    });
  }
  decideApproval(id:string,route:string,decision:'approve'|'reject') {
    const outcome=this.tx(()=>{
      const now=Date.now();
      const task=this.get(id);
      if(!task||task.route!==route)return undefined;
      const prior=this.db.prepare('SELECT decision FROM approvals WHERE task_id=? AND route=?').get(id,route);
      if(prior){
        if(prior.decision==='expired')return 'expired' as const;
        if(prior.decision!==decision)throw new ApprovalStateError('此审批已有决定，不能更改。');
        return this.get(id);
      }
      if(task.state!=='waiting_approval')throw new ApprovalStateError('此任务没有待处理的审批。');
      if(task.created_at+APPROVAL_TTL_MS<=now){
        this.expireApproval(task,now);
        return 'expired' as const;
      }
      this.db.prepare('INSERT INTO approvals VALUES (?,?,?,?)').run(id,route,decision,now);
      this.db.prepare('UPDATE tasks SET state=? WHERE id=?').run(decision==='approve'?'queued':'cancelled',id);
      if(decision==='reject')this.notice(task,'任务 '+id+' 未获批准，未执行。');
      return this.get(id);
    });
    if(outcome==='expired')throw new ApprovalStateError('审批已过期。任务未执行，请重新提交。');
    return outcome;
  }
  private expireApproval(task:Task,now:number) {
    this.db.prepare('INSERT INTO approvals VALUES (?,?,?,?)').run(task.id,task.route,'expired',now);
    this.db.prepare("UPDATE tasks SET state='cancelled',error=? WHERE id=?").run('审批已过期，任务未执行。',task.id);
    this.notice(task,`任务 ${task.id} 审批已过期，未执行。`);
  }
  addFollowup(id:string,route:string,eventId:string,text:string) {
    return this.tx(()=>{
      const task=this.get(id);
      if(!task||task.route!==route)return undefined;
      const prior=this.db.prepare('SELECT task_id,text FROM followups WHERE route=? AND event_id=?').get(route,eventId);
      if(prior){
        if(prior.task_id!==id || prior.text!==text)throw new EventConflictError('跟进消息 ID 已用于其它内容或任务。');
        return {duplicate:true};
      }
      if(task.cancel_requested || (task.state!=='queued' && !(task.state==='running' && task.lease_until!>Date.now()))) {
        throw new FollowupStateError('当前任务不再接收跟进，不会自动重开。');
      }
      const count=Number(this.db.prepare('SELECT count(*) AS n FROM followups WHERE task_id=?').get(id)?.n);
      if(count>=30)throw new FollowupStateError('单个任务最多接收 30 条跟进。');
      this.db.prepare('INSERT INTO followups(route,event_id,task_id,text,created_at) VALUES (?,?,?,?,?)')
        .run(route,eventId,id,text,Date.now());
      return {duplicate:false};
    });
  }
  followups(id:string,route:string){
    const rows=this.db.prepare(`SELECT f.event_id AS eventId,f.text,f.created_at AS createdAt,
      CASE WHEN f.processed=1 THEN 'processed'
        WHEN t.cancel_requested=0 AND (t.state='queued' OR (t.state='running' AND t.lease_until>?)) THEN 'pending'
        ELSE 'unconfirmed' END AS status
      FROM tasks t LEFT JOIN followups f ON f.task_id=t.id WHERE t.id=? AND t.route=? ORDER BY f.rowid`)
      .all(Date.now(),id,route);
    return rows.length?rows.filter(row=>row.eventId!==null):undefined;
  }
  readFollowups(id:string,token:string):FollowupInput[]{
    return this.db.prepare(`SELECT f.event_id AS eventId,f.text FROM followups f JOIN tasks t ON f.task_id=t.id
      WHERE t.id=? AND t.token=? AND t.state='running' AND t.cancel_requested=0 AND t.lease_until>? ORDER BY f.rowid`)
      .all(id,token,Date.now()) as unknown as FollowupInput[];
  }
  claim(leaseMs: number, now = Date.now()) {
    return this.tx(() => {
      const row = this.db.prepare("SELECT id FROM tasks WHERE state='queued' ORDER BY created_at,rowid LIMIT 1").get();
      if (!row) return undefined;
      const id = String(row.id);
      this.db.prepare("UPDATE tasks SET state='running',token=?,lease_until=? WHERE id=?").run(randomUUID(),now+leaseMs,id);
      return this.get(id)!;
    });
  }
  heartbeat(id: string, token: string, leaseMs: number) {
    return this.db.prepare("UPDATE tasks SET lease_until=? WHERE id=? AND token=? AND state='running' AND lease_until>?")
      .run(Date.now()+leaseMs,id,token,Date.now()).changes === 1;
  }
  session(id: string, token: string, session: string) {
    this.db.prepare("UPDATE tasks SET session=? WHERE id=? AND token=? AND state='running'").run(session,id,token);
  }
  notice(task: Task, text: string) {
    const id=task.id+':terminal', now=Date.now();
    this.db.prepare('INSERT OR IGNORE INTO outbox VALUES (?,?,?,?)').run(id,task.route,text,now);
    this.db.prepare(`INSERT OR IGNORE INTO external_outbox(id,task_id,task_state,due_at)
      SELECT ?,s.task_id,t.state,? FROM external_sources s JOIN tasks t ON t.id=s.task_id WHERE s.task_id=?`)
      .run(id,now,task.id);
  }
  finish(id: string, token: string, state: 'succeeded'|'failed'|'cancelled', result: Result | null, error: string | null, readFollowups: Iterable<string> = []) {
    this.tx(() => {
      const task = this.get(id);
      if (!task || task.token !== token || task.state !== 'running' || task.lease_until! <= Date.now()) return;
      if (task.cancel_requested) { state = 'cancelled'; result = null; error = null; }
      this.db.prepare('UPDATE tasks SET state=?,result=?,error=?,token=NULL,lease_until=NULL WHERE id=?')
        .run(state,result ? JSON.stringify(result) : null,error,id);
      if(state==='succeeded') {
        const mark=this.db.prepare('UPDATE followups SET processed=1 WHERE task_id=? AND event_id=?');
        for(const eventId of readFollowups)mark.run(id,eventId);
      }
      this.notice(task, state === 'succeeded' ? `任务 ${id} 已完成：${result!.summary.slice(0,1500)}\n${result!.verification}` : `任务 ${id}：${state}${error ? ' · '+error : ''}`);
    });
  }
  recover(now = Date.now()) {
    return this.tx(() => {
      const staleApprovals=this.db.prepare("SELECT * FROM tasks WHERE state='waiting_approval' AND created_at<=?").all(now-APPROVAL_TTL_MS) as unknown as Task[];
      for(const task of staleApprovals)this.expireApproval(task,now);
      const expired = this.db.prepare("SELECT * FROM tasks WHERE state='running' AND lease_until<=?").all(now) as unknown as Task[];
      for (const task of expired) {
        this.db.prepare("UPDATE tasks SET state='needs_review',token=NULL,lease_until=NULL WHERE id=?").run(task.id);
        this.notice(task,`任务 ${task.id} 执行状态待核对：Worker 失联，未自动重跑。`);
      }
      return expired.length;
    });
  }
  cancel(id: string, route: string) {
    return this.tx(() => {
      const task = this.get(id);
      if (!task || task.route !== route) return undefined;
      if (task.state === 'queued') {
        this.db.prepare("UPDATE tasks SET state='cancelled',cancel_requested=1 WHERE id=?").run(id);
        this.notice(task,`任务 ${id} 已取消。`);
      } else if (task.state === 'running') {
        this.db.prepare('UPDATE tasks SET cancel_requested=1 WHERE id=?').run(id);
      }
      return this.get(id);
    });
  }
  close() { this.db.close(); }
}
