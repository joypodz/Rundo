import {Conflict} from '../../../packages/db/src/index.ts';
import type {Queryable} from '../../../packages/db/src/postgres-outbox.ts';
import type {MockTransportEvent,Principal} from '../../../packages/protocol/src/preview.ts';

export function readPostgresCompletionSecret(steering:boolean,token:string,channelSecret?:string,env=process.env){
  const secret=env.RUNDO_MOCK_PG_COMPLETION_SECRET;
  if(secret===undefined)return undefined;
  if(!steering||!/^[a-f0-9]{64}$/.test(secret)||secret===token||secret===channelSecret)
    throw Error('PostgreSQL 模拟完成申请须开启模拟转向，并配置独立的 64 位十六进制密钥');
  return secret;
}

// Called only by the signed Mock intent route. Observed terminal statuses never use this function.
export const postgresMockCompletionMigration=`
  CREATE TABLE IF NOT EXISTS rundo_mock_completion_intents(
    task_id text PRIMARY KEY REFERENCES rundo_tasks(id),
    execution_id text NOT NULL UNIQUE REFERENCES rundo_mock_executions(id),
    seq bigint NOT NULL CHECK(seq=1)
  );
  CREATE OR REPLACE FUNCTION rundo_mock_request_completion(p_tenant text,p_actor text,p_task text,
    p_execution text,p_seq bigint,p_now bigint) RETURNS text LANGUAGE plpgsql AS $completion$
  DECLARE target rundo_tasks%ROWTYPE; previous rundo_mock_completion_intents%ROWTYPE;
  BEGIN
    -- Share the row lock with steering admission, settlement, dismissal and cancellation.
    target:=rundo_mock_steering_task(p_tenant,p_actor,p_task);
    IF target.id IS NULL OR target.external_id<>p_execution OR target.channel NOT IN ('web','cli','vscode')
      THEN RETURN NULL; END IF;
    SELECT * INTO previous FROM rundo_mock_completion_intents WHERE task_id=p_task;
    IF previous.task_id IS NOT NULL THEN
      IF previous.execution_id=p_execution AND previous.seq=p_seq AND target.state='succeeded'
        THEN RETURN 'duplicate'; END IF;
      RETURN 'conflict';
    END IF;
    IF p_seq<>1 OR NOT rundo_mock_steering_can_send(target,p_now) THEN RETURN 'conflict'; END IF;
    PERFORM 1 FROM rundo_mock_executions WHERE id=p_execution AND idempotency_key=p_task||':start'
      AND state='running' AND cancel_at IS NULL AND finish_at>p_now FOR UPDATE;
    IF NOT FOUND THEN RETURN 'conflict'; END IF;
    IF EXISTS(SELECT 1 FROM rundo_mock_steering s WHERE s.task_id=p_task AND s.external_id=p_execution
      AND s.origin='operator' AND s.state IN ('pending','sending','review')
      AND NOT EXISTS(SELECT 1 FROM rundo_mock_steering_reviews d WHERE d.command_id=s.id))
      THEN RETURN 'held'; END IF;

    INSERT INTO rundo_mock_completion_intents(task_id,execution_id,seq) VALUES(p_task,p_execution,p_seq);
    UPDATE rundo_mock_executions SET state='succeeded' WHERE id=p_execution;
    UPDATE rundo_tasks SET state='succeeded',summary='已确认模拟完成申请，无真实执行内容。' WHERE id=p_task;
    INSERT INTO rundo_task_receipts(id,task_id,kind,state) VALUES(p_task||':terminal',p_task,'terminal','succeeded');
    DELETE FROM rundo_recovery_delays WHERE task_id=p_task;
    RETURN 'completed';
  END;
  $completion$;
`;

export class PostgresMockCompletion {
  private readonly db:Queryable;
  private readonly now:()=>number;
  constructor(db:Queryable,now=Date.now){this.db=db;this.now=now;}
  async acceptMockAgentStatus(who:Principal,id:string,event:MockTransportEvent,preCompletion=false){
    if(!preCompletion||event.state!=='succeeded'||!Number.isSafeInteger(event.seq))return undefined;
    const {rows}=await this.db.query<{outcome:string|null}>(
      'SELECT rundo_mock_request_completion($1,$2,$3,$4,$5,$6) AS outcome',
      [who.tenant,who.actor,id,event.externalId,event.seq,this.now()]);
    const outcome=rows[0]?.outcome;
    if(outcome==='held')return {state:'running' as const,completion:'held' as const,reason:'operator-steering' as const};
    if(outcome==='conflict')throw new Conflict('模拟完成申请序号或原执行状态不匹配');
    if(outcome==='completed'||outcome==='duplicate')return {seq:event.seq,state:'succeeded' as const,duplicate:outcome==='duplicate'};
    return undefined;
  }
}
