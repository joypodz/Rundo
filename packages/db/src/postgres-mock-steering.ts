import {createHash,randomUUID} from 'node:crypto';
import type {Principal} from '@rundo/protocol';
import {Conflict} from './index.ts';
import type {Queryable} from './postgres-outbox.ts';

const lifetimeCap=8,delegatedCap=7,reviewMs=10_000;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Origin='operator'|'delegated';
type State='pending'|'sending'|'acknowledged'|'review'|'cancelled';

// Opt-in SQL proof only: not applied by the PostgreSQL preview, and no Worker uses these functions.
export const postgresMockSteeringMigration=`
  CREATE TABLE IF NOT EXISTS rundo_mock_steering (
    ordinal bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
    id text PRIMARY KEY, task_id text NOT NULL REFERENCES rundo_tasks(id), external_id text NOT NULL,
    request_id text NOT NULL, fingerprint text NOT NULL, instruction text NOT NULL,
    origin text NOT NULL CHECK (origin IN ('operator','delegated')),
    state text NOT NULL CHECK (state IN ('pending','sending','acknowledged','review','cancelled')),
    sent_at bigint, UNIQUE(task_id,request_id),
    CHECK (CASE WHEN state IN ('pending','sending') THEN octet_length(instruction) BETWEEN 1 AND 2000 ELSE instruction='' END)
  );
  CREATE INDEX IF NOT EXISTS rundo_mock_steering_order ON rundo_mock_steering(task_id,ordinal);
  CREATE OR REPLACE FUNCTION rundo_mock_steering_task(p_tenant text,p_actor text,p_task text)
  RETURNS rundo_tasks LANGUAGE sql AS $steer_lock$
    SELECT * FROM rundo_tasks t WHERE t.tenant=p_tenant AND t.actor=p_actor AND t.id=p_task
      AND t.driver_id='preview-mock' AND NOT t.external_source AND t.installation<>'rundo-mock-schedule'
      AND t.external_id IS NOT NULL FOR UPDATE
  $steer_lock$;
  CREATE OR REPLACE FUNCTION rundo_mock_steering_can_send(t rundo_tasks,p_now bigint) RETURNS boolean LANGUAGE sql AS $steer_active$
    SELECT t.id IS NOT NULL AND t.state='running' AND NOT t.cancel_pending AND NOT EXISTS
      (SELECT 1 FROM rundo_task_children c WHERE c.task_id=t.id AND c.expires_at<=p_now)
  $steer_active$;
  CREATE OR REPLACE FUNCTION rundo_mock_steering_enqueue(
    p_tenant text,p_actor text,p_task text,p_request text,p_id text,p_instruction text,p_fingerprint text,p_origin text,p_now bigint
  ) RETURNS TABLE(command_id text,duplicate boolean) LANGUAGE plpgsql AS $steer_enqueue$
  DECLARE
    target rundo_tasks%ROWTYPE;
    previous rundo_mock_steering%ROWTYPE;
  BEGIN
    target:=rundo_mock_steering_task(p_tenant,p_actor,p_task);
    IF target.id IS NULL THEN RETURN; END IF;
    SELECT * INTO previous FROM rundo_mock_steering WHERE task_id=p_task AND request_id=p_request;
    IF previous.id IS NOT NULL THEN
      IF previous.fingerprint<>p_fingerprint OR previous.origin<>p_origin OR previous.external_id<>target.external_id THEN
        RAISE EXCEPTION 'incompatible idempotency' USING ERRCODE='RU011';
      END IF;
      RETURN QUERY SELECT previous.id,true;
      RETURN;
    END IF;
    IF NOT rundo_mock_steering_can_send(target,p_now) THEN
      RAISE EXCEPTION 'inactive target' USING ERRCODE='RU012';
    END IF;
    IF (SELECT count(*) FROM rundo_mock_steering WHERE task_id=p_task)>=${lifetimeCap} OR
      (p_origin='delegated' AND (SELECT count(*) FROM rundo_mock_steering
        WHERE task_id=p_task AND origin='delegated')>=${delegatedCap}) THEN
      RAISE EXCEPTION 'steering cap reached' USING ERRCODE='RU013';
    END IF;
    INSERT INTO rundo_mock_steering(id,task_id,external_id,request_id,fingerprint,instruction,origin,state)
      VALUES(p_id,p_task,target.external_id,p_request,p_fingerprint,p_instruction,p_origin,'pending');
    RETURN QUERY SELECT p_id,false;
  END;
  $steer_enqueue$;
  CREATE OR REPLACE FUNCTION rundo_mock_steering_claim(p_tenant text,p_actor text,p_task text,p_now bigint)
  RETURNS TABLE(command_id text,instruction text,execution_id text) LANGUAGE plpgsql AS $steer_claim$
  DECLARE target rundo_tasks%ROWTYPE;
  BEGIN
    target:=rundo_mock_steering_task(p_tenant,p_actor,p_task);
    IF NOT rundo_mock_steering_can_send(target,p_now) THEN RETURN; END IF;
    UPDATE rundo_mock_steering s SET state='review',instruction='' WHERE s.task_id=p_task
      AND s.state='sending' AND s.sent_at<=p_now-${reviewMs};
    IF EXISTS(SELECT 1 FROM rundo_mock_steering s WHERE s.task_id=p_task AND s.state IN ('sending','review'))
      THEN RETURN; END IF;
    RETURN QUERY UPDATE rundo_mock_steering s SET state='sending',sent_at=p_now WHERE s.id=(
      SELECT q.id FROM rundo_mock_steering q WHERE q.task_id=p_task AND q.state='pending'
        AND q.external_id=target.external_id ORDER BY CASE q.origin WHEN 'operator' THEN 0 ELSE 1 END,q.ordinal LIMIT 1
    ) RETURNING s.id,s.instruction,s.external_id;
  END;
  $steer_claim$;
  CREATE OR REPLACE FUNCTION rundo_mock_steering_settle(p_tenant text,p_actor text,p_task text,p_id text,p_execution text,
    p_state text,p_now bigint) RETURNS boolean LANGUAGE plpgsql AS $steer_settle$
  DECLARE target rundo_tasks%ROWTYPE;
  BEGIN
    target:=rundo_mock_steering_task(p_tenant,p_actor,p_task);
    IF NOT rundo_mock_steering_can_send(target,p_now) OR target.external_id<>p_execution THEN RETURN false; END IF;
    UPDATE rundo_mock_steering SET state=CASE WHEN sent_at<=p_now-${reviewMs} THEN 'review' ELSE p_state END,instruction=''
      WHERE id=p_id AND task_id=p_task AND external_id=p_execution AND state='sending';
    RETURN FOUND;
  END;
  $steer_settle$;
  CREATE OR REPLACE FUNCTION rundo_mock_steering_clear_terminal() RETURNS trigger LANGUAGE plpgsql AS $steer_clear$
  BEGIN
    UPDATE rundo_mock_steering SET instruction='',state=CASE WHEN state='sending' THEN 'review' ELSE 'cancelled' END
      WHERE task_id=NEW.id AND state IN ('pending','sending');
    RETURN NEW;
  END;
  $steer_clear$;
  CREATE OR REPLACE TRIGGER rundo_mock_steering_clear AFTER UPDATE OF state,cancel_pending ON rundo_tasks
    FOR EACH ROW WHEN (NEW.cancel_pending OR NEW.state IN ('cancelled','failed','succeeded'))
    EXECUTE FUNCTION rundo_mock_steering_clear_terminal();
`;

/** Independent internal test contract. Passing text through a claim does not authorize executing it. */
export class PostgresMockSteering {
  private readonly database:Queryable;
  private readonly now:()=>number;
  constructor(database:Queryable,now=Date.now){this.database=database;this.now=now;}
  async enqueue(who:Principal,taskId:string,requestId:string,instruction:string,origin:Origin){
    if(!uuid.test(taskId)||!uuid.test(requestId)||typeof instruction!=='string'||!instruction.trim()||
      !instruction.isWellFormed()||Buffer.byteLength(instruction)>2000||instruction.includes('\0')||
      (origin!=='operator'&&origin!=='delegated'))throw new Conflict('模拟转向参数无效');
    const fingerprint=createHash('sha256').update(instruction).digest('hex');
    try{
      const {rows}=await this.database.query<{id:string;duplicate:boolean}>(`
        SELECT command_id AS id,duplicate FROM rundo_mock_steering_enqueue($1,$2,$3,$4,$5,$6,$7,$8,$9)
      `,[who.tenant,who.actor,taskId,requestId,randomUUID(),instruction,fingerprint,origin,this.now()]);
      return rows[0];
    }catch(error){
      const code=error&&typeof error==='object'&&'code' in error?error.code:undefined;
      if(code==='RU011')throw new Conflict('模拟转向请求已用于其他内容或来源');
      if(code==='RU012')throw new Conflict('模拟任务不在运行、正在停止或租约已过期');
      if(code==='RU013')throw new Conflict('模拟转向次数已达上限');
      throw error;
    }
  }
  async claim(who:Principal,taskId:string){
    const {rows}=await this.database.query<{id:string;instruction:string;executionId:string}>(`
      SELECT command_id AS id,instruction,execution_id AS "executionId"
      FROM rundo_mock_steering_claim($1,$2,$3,$4)
    `,[who.tenant,who.actor,taskId,this.now()]);
    return rows[0];
  }
  async settle(who:Principal,taskId:string,id:string,executionId:string,state:'acknowledged'|'review'){
    if(state!=='acknowledged'&&state!=='review')throw new Conflict('模拟转向确认无效');
    const {rows}=await this.database.query<{recorded:boolean}>(`
      SELECT rundo_mock_steering_settle($1,$2,$3,$4,$5,$6,$7) AS recorded
    `,[who.tenant,who.actor,taskId,id,executionId,state,this.now()]);
    return rows[0]?.recorded===true;
  }
  async timeline(who:Principal,taskId:string){
    const {rows}=await this.database.query<{id:string;state:State;origin:Origin}>(`
      SELECT s.id,CASE WHEN s.state='sending' AND s.sent_at<=$4::bigint-${reviewMs} THEN 'review' ELSE s.state END AS state,s.origin
      FROM rundo_mock_steering s JOIN rundo_tasks t ON t.id=s.task_id
      WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3 ORDER BY s.ordinal LIMIT ${lifetimeCap}
    `,[who.tenant,who.actor,taskId,this.now()]);
    return rows;
  }
}
