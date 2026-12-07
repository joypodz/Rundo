import {randomUUID} from 'node:crypto';
import type {Driver,DriverCapabilities,StartRequest} from '@rundo/agent-drivers';
import {mockExecutionFingerprint,mockExecutionTiming} from '@rundo/agent-drivers/durable-mock';
import type {Queryable} from '@rundo/db/postgres-outbox';
import type {RemoteStatus} from '@rundo/protocol';

export const postgresMockExecutionMigration=`
  CREATE TABLE IF NOT EXISTS rundo_mock_executions(
    idempotency_key text PRIMARY KEY,id text NOT NULL UNIQUE,fingerprint text NOT NULL,
    state text NOT NULL CHECK(state IN ('running','succeeded','cancelled')),
    finish_at bigint NOT NULL,cancel_at bigint
  );
`;

export class PostgresMockDriver implements Driver {
  readonly capabilities:DriverCapabilities={protocolVersion:1,execution:'hosted',recoveryLookup:true,cancellation:true};
  private readonly db:Queryable;
  private readonly now:()=>number;
  constructor(db:Queryable,now=Date.now){this.db=db;this.now=now;}
  async start({idempotencyKey,runId,prompt}:StartRequest){
    const {rows}=await this.db.query<{id:string}>(`
      INSERT INTO rundo_mock_executions VALUES($1,$2,$3,'running',$4,NULL)
      ON CONFLICT(idempotency_key) DO UPDATE SET fingerprint=EXCLUDED.fingerprint
      WHERE rundo_mock_executions.fingerprint=EXCLUDED.fingerprint
      RETURNING id
    `,[idempotencyKey,randomUUID(),mockExecutionFingerprint(runId,prompt),this.now()+mockExecutionTiming.completionMs]);
    if(!rows[0])throw Error('Mock 请求标识已绑定不同内容');
    return {externalId:rows[0].id};
  }
  async lookup(key:string){
    const {rows}=await this.db.query<{id:string}>('SELECT id FROM rundo_mock_executions WHERE idempotency_key=$1',[key]);
    return rows[0]?{externalId:rows[0].id}:undefined;
  }
  async getStatus(id:string):Promise<RemoteStatus>{
    type Row={state:'running'|'succeeded'|'cancelled'};
    const {rows}=await this.db.query<Row>(`
      UPDATE rundo_mock_executions SET state=CASE
        WHEN cancel_at<=$2 AND cancel_at<finish_at THEN 'cancelled' ELSE 'succeeded' END
      WHERE id=$1 AND state='running' AND (finish_at<=$2 OR cancel_at<=$2)
      RETURNING state
    `,[id,this.now()]);
    const row=rows[0]??(await this.db.query<Row>('SELECT state FROM rundo_mock_executions WHERE id=$1',[id])).rows[0];
    if(!row)throw Error('未找到原模拟执行');
    return row.state==='succeeded'?{state:'succeeded',summary:'模拟完成，无真实代码变更。'}:{state:row.state};
  }
  async requestCancel(id:string){
    const now=this.now();
    // Keep the original cancellation deadline when the request is replayed.
    const changed=await this.db.query<{id:string}>(`
      UPDATE rundo_mock_executions SET cancel_at=$3 WHERE id=$1 AND state='running'
        AND finish_at>$2 AND cancel_at IS NULL RETURNING id
    `,[id,now,now+mockExecutionTiming.cancellationMs]);
    if(!changed.rows.length&&!(await this.db.query('SELECT id FROM rundo_mock_executions WHERE id=$1',[id])).rows.length)
      throw Error('未找到原模拟执行');
  }
}
