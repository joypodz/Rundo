import type {PreviewDriverCapabilities} from '../../../apps/server/src/mock-steering-capability.ts';
import {createHash,randomUUID} from 'node:crypto';
import type {Driver,StartRequest} from '../../../packages/agent-drivers/src/index.ts';
import {mockExecutionFingerprint,mockExecutionTiming} from '../agent-drivers/durable-mock.ts';
import type {Queryable} from '../../../packages/db/src/postgres-outbox.ts';
import type {RemoteStatus} from '../../../packages/protocol/src/index.ts';

export const postgresMockExecutionMigration=`
  CREATE TABLE IF NOT EXISTS rundo_mock_executions(
    idempotency_key text PRIMARY KEY,id text NOT NULL UNIQUE,fingerprint text NOT NULL,
    state text NOT NULL CHECK(state IN ('running','succeeded','cancelled')),
    finish_at bigint NOT NULL,cancel_at bigint
  );
`;

// Applied only after the opted-in steering queue exists. No instruction text is stored here.
export const postgresMockSteeringAcknowledgementMigration=`
  CREATE TABLE IF NOT EXISTS rundo_mock_steering_ack (
    command_id text PRIMARY KEY REFERENCES rundo_mock_steering(id),
    execution_id text NOT NULL REFERENCES rundo_mock_executions(id),
    fingerprint text NOT NULL
  );
`;

export class PostgresMockDriver implements Driver {
  readonly capabilities:PreviewDriverCapabilities;
  private readonly db:Queryable;
  private readonly now:()=>number;
  constructor(db:Queryable,now=Date.now,steering=false){
    this.db=db;this.now=now;
    this.capabilities={protocolVersion:1,execution:'hosted',recoveryLookup:true,cancellation:true,...(steering?{mockSteering:true}:{})};
  }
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
  async steerMock(executionId:string,id:string,instruction:string){
    if(!this.capabilities.mockSteering)throw Error('PostgreSQL 模拟转向未开启');
    const fingerprint=createHash('sha256').update(instruction).digest('hex');
    const {rows}=await this.db.query<{id:string}>(`
      INSERT INTO rundo_mock_steering_ack(command_id,execution_id,fingerprint)
      SELECT q.id,e.id,q.fingerprint FROM rundo_mock_steering q
      JOIN rundo_mock_executions e ON e.id=q.external_id
      JOIN rundo_tasks t ON t.id=q.task_id AND t.external_id=e.id
      WHERE q.id=$1 AND e.id=$2 AND q.fingerprint=$3 AND q.state='sending' AND t.state='running'
        AND NOT t.cancel_pending AND e.state='running' AND e.finish_at>$4 AND e.cancel_at IS NULL
      ON CONFLICT(command_id) DO NOTHING RETURNING command_id AS id
    `,[id,executionId,fingerprint,this.now()]);
    if(rows.length===1)return;
    const confirmation=await this.db.query<{matching:boolean}>(`
      SELECT EXISTS(SELECT 1 FROM rundo_mock_steering_ack
        WHERE command_id=$1 AND execution_id=$2 AND fingerprint=$3) AS matching
    `,[id,executionId,fingerprint]);
    if(confirmation.rows[0]?.matching!==true)throw Error('未核实 PostgreSQL 模拟转向确认');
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
