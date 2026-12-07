import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {MockScheduleInstallation,type MockScheduleRequest,type Principal,type Inbound} from '@rundo/protocol';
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
type Due=Item&Principal&{prompt:string};

export class MockScheduleRows {
  private readonly db:DatabaseSync;
  private readonly now:()=>number;
  constructor(db:DatabaseSync,now:()=>number){this.db=db;this.now=now;}
  private detail(who:Principal,id:string){
    const item=this.db.prepare(`SELECT ${fields} FROM mock_schedules WHERE tenant=? AND actor=? AND id=?`)
      .get(who.tenant,who.actor,id) as unknown as Item|undefined;
    return item?{...item,mode:'readonly' as const}:undefined;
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
    return {schedule:this.detail(who,id)!,duplicate:false};
  }
  list(who:Principal){
    return (this.db.prepare(`SELECT ${fields} FROM mock_schedules WHERE tenant=? AND actor=? ORDER BY id`)
      .all(who.tenant,who.actor) as unknown as Item[]).map(x=>({...x,mode:'readonly' as const}));
  }
  stop(who:Principal,id:string){
    this.db.prepare(`UPDATE mock_schedules SET state='stopped',next_at=NULL WHERE id=? AND tenant=? AND actor=? AND state='scheduled'`)
      .run(id,who.tenant,who.actor);
    return this.detail(who,id);
  }
  tick(admit:(who:Principal,event:Inbound)=>string){
    const now=this.now();
    const rows=this.db.prepare(`SELECT s.id,s.tenant,s.actor,s.prompt,s.interval_seconds AS intervalSeconds,
      s.max_runs AS maxRuns,s.issued_runs AS issuedRuns FROM mock_schedules s LEFT JOIN tasks t ON t.id=s.last_task_id
      WHERE s.state='scheduled' AND s.next_at<=? AND (t.id IS NULL OR t.state IN ('succeeded','failed','cancelled'))
      ORDER BY s.next_at,s.id LIMIT 10`).all(now) as unknown as Due[];
    for(const row of rows){
      const next=row.issuedRuns+1,complete=next===row.maxRuns;
      const taskId=admit({tenant:row.tenant,actor:row.actor},{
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
