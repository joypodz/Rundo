import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import type {RemoteStatus} from '@rundo/protocol';
import type {Driver,DriverCapabilities,StartRequest} from './index.ts';

const completionMs=1000,cancellationMs=120;
type Row={id:string;fingerprint:string;state:'running'|'succeeded'|'cancelled'};

/** Independent synthetic executor store. Never runs a command or stores prompt text. */
export class DurableMockDriver implements Driver {
  readonly capabilities:DriverCapabilities={protocolVersion:1,execution:'hosted',recoveryLookup:true,cancellation:true,mockSteering:true};
  private readonly db:DatabaseSync;
  private readonly now:()=>number;
  constructor(path:string,now=Date.now){
    this.now=now;
    this.db=new DatabaseSync(path);
    try{
      this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS mock_executions(
          idempotency_key TEXT PRIMARY KEY,id TEXT NOT NULL UNIQUE,fingerprint TEXT NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('running','succeeded','cancelled')),
          finish_at INTEGER NOT NULL,cancel_at INTEGER
        ) WITHOUT ROWID;`);
    }catch(error){this.db.close();throw error;}
  }
  close(){this.db.close();}
  async start({idempotencyKey,runId,prompt}:StartRequest){
    const fingerprint=createHash('sha256').update(JSON.stringify([runId,prompt])).digest('hex');
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const fresh=randomUUID();
      this.db.prepare(`INSERT OR IGNORE INTO mock_executions VALUES(?,?,?,'running',?,NULL)`)
        .run(idempotencyKey,fresh,fingerprint,this.now()+completionMs);
      const row=this.db.prepare(`SELECT id,fingerprint FROM mock_executions WHERE idempotency_key=?`)
        .get(idempotencyKey) as Pick<Row,'id'|'fingerprint'>|undefined;
      if(!row||row.fingerprint!==fingerprint)throw Error('Mock 请求标识已绑定不同内容');
      this.db.exec('COMMIT');
      return {externalId:row.id};
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  async lookup(key:string){
    const row=this.db.prepare('SELECT id FROM mock_executions WHERE idempotency_key=?').get(key) as {id:string}|undefined;
    return row?{externalId:row.id}:undefined;
  }
  async getStatus(id:string):Promise<RemoteStatus>{
    const now=this.now();
    // If both deadlines passed during downtime, the earlier event decides.
    this.db.prepare(`UPDATE mock_executions SET state=CASE
      WHEN cancel_at<=? AND cancel_at<finish_at THEN 'cancelled' ELSE 'succeeded' END
      WHERE id=? AND state='running' AND (finish_at<=? OR cancel_at<=?)`).run(now,id,now,now);
    const row=this.db.prepare('SELECT state FROM mock_executions WHERE id=?').get(id) as Pick<Row,'state'>|undefined;
    if(!row)throw Error('未找到原模拟执行');
    return row.state==='succeeded'?{state:'succeeded',summary:'模拟完成，无真实代码变更。'}:{state:row.state};
  }
  async requestCancel(id:string){
    const now=this.now();
    const reply=this.db.prepare(`UPDATE mock_executions SET cancel_at=CASE
      WHEN state='running' AND finish_at>? THEN COALESCE(cancel_at,?) ELSE cancel_at END
      WHERE id=?`).run(now,now+cancellationMs,id);
    if(reply.changes!==1)throw Error('未找到原模拟执行');
  }
  async steerMock(id:string){
    if((await this.getStatus(id)).state!=='running')throw Error('模拟执行已结束');
    // Acknowledge only; this fixture never receives or interprets a real instruction.
  }
}
