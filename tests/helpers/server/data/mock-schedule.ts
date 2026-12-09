import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {MockScheduleInstallation,type MockScheduleRequest,type Principal,type Inbound} from '../../protocol/preview.ts';
import {Conflict} from './index.ts';

export const mockScheduleMigration=`
  CREATE TABLE IF NOT EXISTS mock_schedules(
    id TEXT PRIMARY KEY,tenant TEXT NOT NULL,actor TEXT NOT NULL,request_id TEXT NOT NULL,fingerprint TEXT NOT NULL,
    prompt TEXT NOT NULL,interval_seconds INTEGER NOT NULL CHECK(interval_seconds BETWEEN 5 AND 86400),
    max_runs INTEGER NOT NULL CHECK(max_runs BETWEEN 1 AND 8),issued_runs INTEGER NOT NULL DEFAULT 0 CHECK(issued_runs BETWEEN 0 AND max_runs),
    state TEXT NOT NULL CHECK(state IN ('scheduled','stopped','complete')),next_at INTEGER,
    last_task_id TEXT REFERENCES tasks(id),
    UNIQUE(tenant,actor,request_id),CHECK((state='scheduled')=(next_at IS NOT NULL))
  );
  CREATE INDEX IF NOT EXISTS mock_schedules_due ON mock_schedules(next_at) WHERE state='scheduled';
`;
const fields='id,interval_seconds AS intervalSeconds,max_runs AS maxRuns,issued_runs AS issuedRuns,state,next_at AS nextAt,last_task_id AS lastTaskId';
type Item={id:string;intervalSeconds:number;maxRuns:number;issuedRuns:number;state:'scheduled'|'stopped'|'complete';
  nextAt:number|null;lastTaskId:string|null};
type Due=Item&Principal&{prompt:string;observe:number};

export class MockScheduleRows {
  private readonly db:DatabaseSync;
  private readonly now:()=>number;
  constructor(db:DatabaseSync,now:()=>number){
    this.db=db;this.now=now;
    db.exec(`CREATE TABLE IF NOT EXISTS mock_observe_schedules (
      schedule_id TEXT PRIMARY KEY REFERENCES mock_schedules(id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS mock_observe_proposals (
      id TEXT PRIMARY KEY, schedule_id TEXT NOT NULL REFERENCES mock_observe_schedules(schedule_id),
      run INTEGER NOT NULL, created_at INTEGER NOT NULL, dismissed INTEGER NOT NULL DEFAULT 0,
      UNIQUE(schedule_id,run)
    ) WITHOUT ROWID;`);
  }
  private mode(id:string){
    return this.db.prepare('SELECT 1 FROM mock_observe_schedules WHERE schedule_id=?').get(id)?'observe' as const:'readonly' as const;
  }
  private detail(who:Principal,id:string){
    const item=this.db.prepare(`SELECT ${fields} FROM mock_schedules WHERE tenant=? AND actor=? AND id=?`)
      .get(who.tenant,who.actor,id) as unknown as Item|undefined;
    return item?{...item,mode:this.mode(id)}:undefined;
  }
  create(who:Principal,input:MockScheduleRequest){
    const fingerprint=createHash('sha256').update(JSON.stringify([input.mode,input.prompt,input.intervalSeconds,input.maxRuns])).digest('hex');
    const prior=this.db.prepare('SELECT id,fingerprint FROM mock_schedules WHERE tenant=? AND actor=? AND request_id=?')
      .get(who.tenant,who.actor,input.requestId);
    if(prior){
      if(prior.fingerprint!==fingerprint)throw new Conflict('定时请求标识已用于不同请求');
      return {schedule:this.detail(who,String(prior.id))!,duplicate:true};
    }
    const count=this.db.prepare('SELECT count(*) AS n FROM mock_schedules WHERE tenant=? AND actor=?').get(who.tenant,who.actor);
    if(Number(count?.n)>=16)throw new Conflict('模拟定时任务已达上限');
    const id=randomUUID();
    this.db.prepare(`INSERT INTO mock_schedules(
      id,tenant,actor,request_id,fingerprint,prompt,interval_seconds,max_runs,state,next_at
    ) VALUES(?,?,?,?,?,?,?,?,'scheduled',?)`).run(id,who.tenant,who.actor,input.requestId,fingerprint,input.prompt,
      input.intervalSeconds,input.maxRuns,this.now()+input.intervalSeconds*1000);
    if(input.mode==='observe')this.db.prepare('INSERT INTO mock_observe_schedules VALUES(?)').run(id);
    return {schedule:this.detail(who,id)!,duplicate:false};
  }
  list(who:Principal){
    return (this.db.prepare(`SELECT ${fields} FROM mock_schedules WHERE tenant=? AND actor=? ORDER BY id`)
      .all(who.tenant,who.actor) as unknown as Item[]).map(x=>({...x,mode:this.mode(x.id)}));
  }
  stop(who:Principal,id:string){
    this.db.prepare(`UPDATE mock_schedules SET state='stopped',next_at=NULL WHERE id=? AND tenant=? AND actor=? AND state='scheduled'`)
      .run(id,who.tenant,who.actor);
    return this.detail(who,id);
  }
  attention(who:Principal){
    const schedules=this.db.prepare("SELECT COUNT(*) AS n FROM mock_schedules WHERE tenant=? AND actor=? AND state='scheduled'")
      .get(who.tenant,who.actor);
    const pending=this.db.prepare(`SELECT COUNT(*) AS n FROM mock_observe_proposals p JOIN mock_schedules s ON s.id=p.schedule_id
      WHERE s.tenant=? AND s.actor=? AND p.dismissed=0`).get(who.tenant,who.actor);
    return {scheduled:Number(schedules?.n??0),observePending:Number(pending?.n??0)};
  }
  proposals(who:Principal){
    const rows=this.db.prepare(`SELECT p.id,p.schedule_id AS scheduleId,p.run,p.created_at AS createdAt,s.prompt AS suggestion
      FROM mock_observe_proposals p JOIN mock_schedules s ON s.id=p.schedule_id
      WHERE s.tenant=? AND s.actor=? AND p.dismissed=0 ORDER BY p.created_at DESC,p.id LIMIT 21`).all(who.tenant,who.actor);
    return {proposals:rows.slice(0,20),hasMore:rows.length>20,mockOnly:true,executed:false};
  }
  dismissProposal(who:Principal,id:string){
    return Boolean(this.db.prepare(`UPDATE mock_observe_proposals SET dismissed=1
      WHERE id=? AND schedule_id IN (SELECT id FROM mock_schedules WHERE tenant=? AND actor=?)`)
      .run(id,who.tenant,who.actor).changes);
  }
  tick(admit:(who:Principal,event:Inbound)=>string){
    const now=this.now();
    const rows=this.db.prepare(`SELECT s.id,s.tenant,s.actor,s.prompt,s.interval_seconds AS intervalSeconds,
      s.max_runs AS maxRuns,s.issued_runs AS issuedRuns,o.schedule_id IS NOT NULL AS observe
      FROM mock_schedules s LEFT JOIN tasks t ON t.id=s.last_task_id
      LEFT JOIN mock_observe_schedules o ON o.schedule_id=s.id
      WHERE s.state='scheduled' AND s.next_at<=? AND (t.id IS NULL OR t.state IN ('succeeded','failed','cancelled'))
      ORDER BY s.next_at,s.id LIMIT 10`).all(now) as unknown as Due[];
    for(const row of rows){
      const next=row.issuedRuns+1,complete=next===row.maxRuns;
      // Observe never admits a task, allocates a runner, or sends a message.
      if(row.observe)this.db.prepare('INSERT INTO mock_observe_proposals(id,schedule_id,run,created_at) VALUES(?,?,?,?)')
        .run(randomUUID(),row.id,next,now);
      const taskId=row.observe?null:admit({tenant:row.tenant,actor:row.actor},{
        channel:'cli',installation:MockScheduleInstallation,thread:row.id,messageId:row.id+':'+next,text:row.prompt,
      });
      // Same transaction as intake. Restart sees either both records or neither.
      // No late catch-up burst; schedule from the actual admission time.
      this.db.prepare('UPDATE mock_schedules SET issued_runs=?,state=?,next_at=?,last_task_id=? WHERE id=?')
        .run(next,complete?'complete':'scheduled',complete?null:now+row.intervalSeconds*1000,taskId,row.id);
    }
    return rows.length;
  }
}
