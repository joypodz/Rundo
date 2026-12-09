import type {ApprovalDecision,PreviewReceiptScope,Principal,RemoteStatus} from '../../protocol/preview.ts';
import {MockScheduleInstallation,WebChannelSource} from '../../protocol/preview.ts';
import {Conflict,type Approval,type Task} from './index.ts';
import type {PostgresMockSteering} from './postgres-mock-steering.ts';
import {recoveryWatchdog,type ExecutionRepository} from '../../../../packages/db/src/runtime/execution-port.ts';
import {postgresChildrenMigration} from './postgres-children.ts';
import {postgresOutboxMigration,type Queryable} from './postgres-outbox.ts';

const scoped='tenant=$1 AND actor=$2 AND id=$3';
const terminalDelivery=`
  , receipt AS (
    INSERT INTO rundo_task_receipts
      SELECT id||':terminal',id,'terminal',state FROM changed WHERE state IN ('succeeded','failed','cancelled')
    ON CONFLICT DO NOTHING
  ), delivery AS (
    INSERT INTO rundo_outbox(id,task_id,tenant,actor,channel,installation,thread,task_state,due_at)
      SELECT id||':terminal',id,tenant,actor,channel,installation,thread,state,$4
      FROM changed WHERE external_source AND state IN ('succeeded','failed','cancelled')
    ON CONFLICT DO NOTHING
  ), clear_delay AS (
    DELETE FROM rundo_recovery_delays d USING changed c
      WHERE d.task_id=c.id AND c.state IN ('succeeded','failed','cancelled')
  )
`;
export const postgresExecutionMigration=postgresOutboxMigration+`
  CREATE TABLE IF NOT EXISTS rundo_tasks (
    id text PRIMARY KEY, tenant text NOT NULL, actor text NOT NULL,
    channel text NOT NULL CHECK(channel IN ('web','cli','github','feishu','slack','telegram','vscode')),
    installation text NOT NULL, thread text NOT NULL, text text NOT NULL, driver_id text NOT NULL,
    state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','submitting','running','cancel_requested','succeeded','failed','cancelled')),
    external_id text, cancel_pending boolean NOT NULL DEFAULT false, summary text, external_source boolean NOT NULL DEFAULT false,
    CHECK(NOT external_source OR channel IN ('github','feishu','slack','telegram'))
  );
  CREATE TABLE IF NOT EXISTS rundo_approvals (
    id text PRIMARY KEY,task_id text NOT NULL UNIQUE REFERENCES rundo_tasks(id),action_digest text NOT NULL,
    expires_at bigint NOT NULL,state text NOT NULL CHECK(state IN ('pending','approved','rejected','expired','withdrawn'))
  );
  CREATE TABLE IF NOT EXISTS rundo_task_receipts (
    id text PRIMARY KEY,task_id text NOT NULL REFERENCES rundo_tasks(id),
    kind text NOT NULL CHECK(kind IN ('accepted','terminal')),state text NOT NULL
  );
  CREATE TABLE IF NOT EXISTS rundo_recovery_delays (
    task_id text PRIMARY KEY REFERENCES rundo_tasks(id),
    failures integer NOT NULL CHECK(failures BETWEEN 1 AND 6),next_at bigint NOT NULL
  );
  CREATE TABLE IF NOT EXISTS rundo_task_trace (
    task_id text NOT NULL REFERENCES rundo_tasks(id),seq integer NOT NULL,
    kind text NOT NULL CHECK(kind IN ('snapshot','state','approval')),state text NOT NULL,
    PRIMARY KEY(task_id,seq)
  );
  CREATE OR REPLACE FUNCTION rundo_task_event() RETURNS trigger LANGUAGE plpgsql AS $trace$
  BEGIN
    IF TG_OP='INSERT' THEN
      INSERT INTO rundo_task_trace VALUES(NEW.id,1,'state',NEW.state);
    ELSIF OLD.state IS DISTINCT FROM NEW.state THEN
      INSERT INTO rundo_task_trace
        SELECT NEW.id,COALESCE(MAX(seq),0)+1,'state',NEW.state FROM rundo_task_trace WHERE task_id=NEW.id;
    END IF;
    RETURN NEW;
  END;
  $trace$;
  CREATE OR REPLACE FUNCTION rundo_approval_event() RETURNS trigger LANGUAGE plpgsql AS $trace$
  BEGIN
    IF TG_OP='INSERT' OR OLD.state IS DISTINCT FROM NEW.state THEN
      INSERT INTO rundo_task_trace
        SELECT NEW.task_id,COALESCE(MAX(seq),0)+1,'approval',NEW.state FROM rundo_task_trace WHERE task_id=NEW.task_id;
    END IF;
    RETURN NEW;
  END;
  $trace$;
  CREATE OR REPLACE TRIGGER rundo_task_event_trigger AFTER INSERT OR UPDATE OF state ON rundo_tasks
    FOR EACH ROW EXECUTE FUNCTION rundo_task_event();
  CREATE OR REPLACE TRIGGER rundo_approval_event_trigger AFTER INSERT OR UPDATE OF state ON rundo_approvals
    FOR EACH ROW EXECUTE FUNCTION rundo_approval_event();
  INSERT INTO rundo_task_trace
    SELECT id,1,'snapshot',state FROM rundo_tasks t
    WHERE NOT EXISTS(SELECT 1 FROM rundo_task_trace e WHERE e.task_id=t.id)
    ON CONFLICT DO NOTHING;

  CREATE OR REPLACE FUNCTION rundo_request_task_cancel(text,text,text,bigint) RETURNS bigint LANGUAGE sql AS $cancel$

      WITH changed AS (
        UPDATE rundo_tasks SET cancel_pending=true,state=CASE WHEN state='queued' THEN 'cancelled'
          WHEN state='running' THEN 'cancel_requested' ELSE state END
        WHERE ${scoped} AND state IN ('queued','submitting','running','cancel_requested') RETURNING *
      ), withdrawn AS (
        UPDATE rundo_approvals g SET state='withdrawn' FROM changed c
        WHERE g.task_id=c.id AND g.state='pending' AND c.state='cancelled'
      ) ${terminalDelivery} SELECT count(*) FROM changed

  $cancel$;
`+postgresChildrenMigration;

type Row=Omit<Task,'approval'|'recovery'> & {
  pausedUntil:string|number|null;
  approvalId:string|null;actionDigest:string|null;expiresAt:string|number|null;approvalState:Approval['state']|null;
};

export class PostgresExecutionRepository implements ExecutionRepository {
  private readonly database:Queryable;
  private readonly now:()=>number;
  private readonly steering:PostgresMockSteering|undefined;
  constructor(database:Queryable,now=Date.now,steering?:PostgresMockSteering){
    this.database=database;this.now=now;this.steering=steering;
  }
  async get(who:Principal,id:string):Promise<Task|undefined>{
    const {rows}=await this.database.query<Row>(`
      SELECT t.id,t.tenant,t.actor,t.channel,t.installation,t.thread,t.text,t.driver_id AS "driverId",t.state,
        t.external_id AS "externalId",t.cancel_pending::integer AS "cancelPending",t.summary,
        g.id AS "approvalId",g.action_digest AS "actionDigest",g.expires_at AS "expiresAt",g.state AS "approvalState",
        d.next_at AS "pausedUntil"
      FROM rundo_tasks t LEFT JOIN rundo_approvals g ON g.task_id=t.id
      LEFT JOIN rundo_recovery_delays d ON d.task_id=t.id AND d.failures>=${recoveryWatchdog.failures}
      WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3
    `,[who.tenant,who.actor,id]);
    if(!rows[0])return undefined;
    const {approvalId,actionDigest,expiresAt,approvalState,pausedUntil,...row}=rows[0];
    const pause=pausedUntil===null?undefined:Number(pausedUntil);
    const task:Task={...row,...(pause!==undefined&&Number.isSafeInteger(pause)&&{recovery:{pausedUntil:pause}})};
    if(!approvalId||!actionDigest||expiresAt===null||!approvalState)return task;
    const expires=Number(expiresAt);
    if(!Number.isSafeInteger(expires))throw Error('PostgreSQL 审批截止时间格式无效');
    return {...task,approval:{id:approvalId,action:'start',actionDigest,expiresAt:expires,state:approvalState}};
  }
  async taskTree(who:Principal,id:string){
    const {rows}=await this.database.query<{id:string;parentId:string|null;depth:number;state:string;approvalState:string|null}>(`
      WITH RECURSIVE subtree(id,parent,depth) AS (
        SELECT id,NULL::text,0 FROM rundo_tasks WHERE tenant=$1 AND actor=$2 AND id=$3
        UNION ALL
        SELECT c.task_id,c.parent_id,s.depth+1 FROM subtree s JOIN rundo_task_children c ON c.parent_id=s.id
        WHERE s.depth<2
      )
      SELECT t.id,s.parent AS "parentId",s.depth,t.state,g.state AS "approvalState"
      FROM subtree s JOIN rundo_tasks t ON t.id=s.id LEFT JOIN rundo_approvals g ON g.task_id=t.id
      WHERE t.tenant=$1 AND t.actor=$2 ORDER BY s.depth,s.id LIMIT 9
    `,[who.tenant,who.actor,id]);
    return rows;
  }
  async taskState(who:Principal,id:string){
    return (await this.database.query<{state:Task['state']}>(`SELECT state FROM rundo_tasks WHERE ${scoped}`,
      [who.tenant,who.actor,id])).rows[0]?.state;
  }
  async ownsTask(who:Principal,id:string){return Boolean(await this.taskState(who,id));}
  async scopedMockChannelResult(who:Principal,id:string,thread:string,source:PreviewReceiptScope){
    const {rows}=await this.database.query<{state:'succeeded'|'failed';summary:string}>(`
      SELECT state,summary FROM rundo_tasks
      WHERE tenant=$1 AND actor=$2 AND id=$3 AND channel=$4 AND installation=$5 AND thread=$6
      AND external_source AND driver_id='preview-mock' AND state IN ('succeeded','failed') AND summary IS NOT NULL`,
      [who.tenant,who.actor,id,source.channel,source.installation,thread]);
    return rows[0];
  }
  async mockPendingApprovals(who:Principal,thread:string,source:PreviewReceiptScope){
    const {rows}=await this.database.query<{taskId:string;approvalId:string;actionDigest:string;expiresAt:string|number}>(`
      SELECT t.id AS "taskId",g.id AS "approvalId",g.action_digest AS "actionDigest",g.expires_at AS "expiresAt"
      FROM rundo_approvals g JOIN rundo_tasks t ON t.id=g.task_id
      WHERE t.tenant=$1 AND t.actor=$2 AND t.channel=$3 AND t.installation=$4 AND t.thread=$5 AND t.external_source
        AND g.state='pending' AND g.expires_at>$6 ORDER BY g.expires_at,g.id LIMIT 25
    `,[who.tenant,who.actor,source.channel,source.installation,thread,this.now()]);
    return rows.map(row=>({...row,expiresAt:Number(row.expiresAt)}));
  }
  async webInbox(who:Principal){
    const {channel,installation,thread}=WebChannelSource;
    return (await this.database.query(`WITH scoped AS (
        SELECT t.id,t.state,a.state AS approval,CASE WHEN c.task_id IS NULL THEN 0 ELSE 1 END AS child,
          CASE WHEN t.state IN ('submitting','running','cancel_requested') AND d.failures>=${recoveryWatchdog.failures} THEN 1 ELSE 0 END AS recovering,CASE
          WHEN t.state='queued' AND a.state='pending' THEN 0
          WHEN t.state IN ('submitting','running','cancel_requested') AND d.failures>=${recoveryWatchdog.failures} THEN 0
          WHEN t.state IN ('queued','submitting','running','cancel_requested') THEN 1
          ELSE 2 END AS priority
        FROM rundo_tasks t LEFT JOIN rundo_approvals a ON a.task_id=t.id
        LEFT JOIN rundo_task_children c ON c.task_id=t.id LEFT JOIN rundo_recovery_delays d ON d.task_id=t.id
        WHERE t.tenant=$1 AND t.actor=$2 AND t.channel=$3 AND t.installation=$4 AND t.thread=$5
          AND (c.task_id IS NULL OR (((t.state='queued' AND a.state='pending') OR
            (t.state IN ('submitting','running','cancel_requested') AND d.failures>=${recoveryWatchdog.failures})) AND EXISTS(
            SELECT 1 FROM rundo_tasks root WHERE root.id=c.root_id AND root.tenant=t.tenant AND root.actor=t.actor
              AND root.channel=t.channel AND root.installation=t.installation AND root.thread=t.thread
          )))
      ), ranked AS (
        SELECT *,ROW_NUMBER() OVER(PARTITION BY priority ORDER BY recovering,id) AS position FROM scoped
      )
      SELECT id,state,approval,priority,child,recovering FROM ranked WHERE position<=11 ORDER BY priority,recovering,id`,[who.tenant,who.actor,channel,installation,thread])).rows;
  }
  async webTasks(who:Principal,after:string,filter="all"){
    const {channel,installation,thread}=WebChannelSource;
    return (await this.database.query(`SELECT t.id,t.state,a.state AS approval FROM rundo_tasks t
      LEFT JOIN rundo_approvals a ON a.task_id=t.id
      WHERE t.tenant=$1 AND t.actor=$2 AND t.channel=$3 AND t.installation=$4 AND t.thread=$5
        AND t.id>$6 AND NOT EXISTS(SELECT 1 FROM rundo_task_children c WHERE c.task_id=t.id)
        AND CASE $7::text
          WHEN 'all' THEN TRUE
          WHEN 'approval' THEN t.state='queued' AND a.state='pending'
          WHEN 'active' THEN t.state IN ('queued','submitting','running','cancel_requested')
          WHEN 'finished' THEN t.state IN ('succeeded','failed','cancelled')
          ELSE FALSE END
      ORDER BY t.id LIMIT 31`,[who.tenant,who.actor,channel,installation,thread,after,filter])).rows;
  }
  async trace(who:Principal,id:string,after:number){
    const {rows}=await this.database.query<{seq:number;kind:string;state:string}>(`
      SELECT e.seq,e.kind,e.state FROM rundo_task_trace e JOIN rundo_tasks t ON t.id=e.task_id
      WHERE e.task_id=$3 AND t.tenant=$1 AND t.actor=$2 AND e.seq::bigint>$4::bigint ORDER BY e.seq LIMIT 51
    `,[who.tenant,who.actor,id,after]);
    return rows;
  }
  async mockTaskProvenance(who:Principal,id:string){
    const {rows}=await this.database.query(`SELECT t.channel,
      CASE WHEN t.external_source THEN 'signed-fixture' WHEN c.task_id IS NOT NULL THEN 'child'
           WHEN t.installation=$4 THEN 'schedule' ELSE 'internal' END AS admission,
      a.state AS approval,t.state,(m.id IS NOT NULL) AS "originalAttached",
      EXISTS(SELECT 1 FROM rundo_task_trace e WHERE e.task_id=t.id AND e.kind IN ('state','snapshot') AND e.state=t.state
        AND e.state IN ('succeeded','failed','cancelled')) AS "terminalRecorded"
      FROM rundo_tasks t LEFT JOIN rundo_approvals a ON a.task_id=t.id
      LEFT JOIN rundo_task_children c ON c.task_id=t.id
      LEFT JOIN rundo_mock_executions m ON m.id=t.external_id AND m.idempotency_key=t.id||':start'
      WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3 AND t.driver_id='preview-mock'
        AND (t.channel IN ('web','cli','vscode') OR t.external_source)
    `,[who.tenant,who.actor,id,MockScheduleInstallation]);
    return rows[0];
  }
  async mockChildLogTrace(who:Principal,id:string,after:number){
    const {rows}=await this.database.query<{seq:number;kind:string;state:string}>(`
      SELECT e.seq,e.kind,e.state FROM rundo_tasks t
      JOIN rundo_task_children c ON c.task_id=t.id
      JOIN rundo_tasks p ON p.id=c.parent_id AND p.tenant=t.tenant AND p.actor=t.actor
      JOIN rundo_mock_executions m ON m.id=t.external_id AND m.idempotency_key=t.id||':start'
      LEFT JOIN rundo_task_trace e ON e.task_id=t.id AND e.seq::bigint>$4::bigint
      WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3 AND t.driver_id='preview-mock'
        AND NOT t.external_source AND t.channel IN ('web','cli','vscode') AND t.installation<>$5
      ORDER BY e.seq LIMIT 21
    `,[who.tenant,who.actor,id,after,MockScheduleInstallation]);
    if(!rows.length)return undefined;
    return rows.filter(row=>row.seq!==null);
  }
  async runnable(after:string){
    const {rows}=await this.database.query<{id:string;tenant:string;actor:string}>(`
      SELECT t.id,t.tenant,t.actor FROM rundo_tasks t LEFT JOIN rundo_approvals a ON a.task_id=t.id
      LEFT JOIN rundo_recovery_delays d ON d.task_id=t.id
      WHERE t.id>$1 AND t.state IN ('queued','submitting','running','cancel_requested')
        AND (a.state IS NULL OR a.state='approved' OR a.expires_at<=$2)
        AND (d.next_at IS NULL OR d.next_at<=$2)
      ORDER BY t.id LIMIT 25
    `,[after,this.now()]);
    return rows;
  }
  async begin(who:Principal,id:string){
    const {rows}=await this.database.query(`
      UPDATE rundo_tasks SET state='submitting' WHERE ${scoped} AND state='queued' AND NOT cancel_pending
        AND NOT EXISTS(SELECT 1 FROM rundo_approvals WHERE task_id=rundo_tasks.id AND state<>'approved')
        AND NOT EXISTS(SELECT 1 FROM rundo_task_children WHERE task_id=rundo_tasks.id AND expires_at<=$4)
        RETURNING id
    `,[who.tenant,who.actor,id,this.now()]);
    return rows.length===1;
  }
  async expireApproval(who:Principal,id:string){
    const {rows}=await this.database.query(`
      WITH gate_task AS (SELECT id FROM rundo_tasks WHERE ${scoped} AND state='queued' FOR UPDATE),
      expired AS (
        UPDATE rundo_approvals g SET state='expired' FROM gate_task t
        WHERE g.task_id=t.id AND g.state='pending' AND g.expires_at<=$4 RETURNING g.task_id
      ), changed AS (
        UPDATE rundo_tasks t SET state='cancelled' FROM expired a WHERE t.id=a.task_id RETURNING t.*
      ) ${terminalDelivery} SELECT state FROM changed
    `,[who.tenant,who.actor,id,this.now()]);
    return rows.length===1;
  }
  async decideApproval(who:Principal,id:string,input:ApprovalDecision){
    const selection=input.decision==='approve'?'approved':'rejected';
    const {rows}=await this.database.query<{state:string}>(`
      WITH owned AS (SELECT id,state FROM rundo_tasks WHERE ${scoped} FOR UPDATE),
      decided AS (
        UPDATE rundo_approvals a SET state=CASE WHEN a.expires_at<=$4 THEN 'expired' ELSE $7 END
        FROM owned t WHERE a.task_id=t.id AND t.state='queued' AND a.state='pending'
          AND a.id=$5 AND a.action_digest=$6 RETURNING a.task_id,a.state
      ), changed AS (
        UPDATE rundo_tasks t SET state='cancelled' FROM decided a
        WHERE t.id=a.task_id AND a.state IN ('rejected','expired') RETURNING t.*
      ) ${terminalDelivery} SELECT state FROM decided
    `,[who.tenant,who.actor,id,this.now(),input.approvalId,input.actionDigest,selection]);
    // The database action above has committed before a conflict is reported to the caller.
    if(rows[0]?.state==='expired')throw new Conflict('审批已过期，任务未执行');
    const task=await this.get(who,id);
    if(!task)return undefined;
    const gate=task.approval;
    if(!gate||gate.id!==input.approvalId||gate.actionDigest!==input.actionDigest)throw new Conflict('审批不匹配此任务与动作');
    if(gate.state!==selection)throw new Conflict('审批已关闭，不能更改');
    return task;
  }
  async attach(who:Principal,id:string,externalId:string){
    await this.database.query(`
      UPDATE rundo_tasks SET external_id=$4,state=CASE WHEN cancel_pending THEN 'cancel_requested' ELSE 'running' END
      WHERE ${scoped} AND state='submitting'
    `,[who.tenant,who.actor,id,externalId]);
  }
  async flagCancel(who:Principal,id:string){
    await this.database.query('SELECT rundo_request_task_cancel($1,$2,$3,$4)',[who.tenant,who.actor,id,this.now()]);
    return this.get(who,id);
  }
  async finish(who:Principal,id:string,externalId:string,status:Exclude<RemoteStatus,{state:'running'}>){
    // Only the attached provider execution can resolve this task. Receipt creation shares the same statement.
    await this.database.query(`
      WITH changed AS (
        UPDATE rundo_tasks SET state=$5,summary=$6 WHERE ${scoped}
          AND external_id=$7 AND state IN ('running','cancel_requested') RETURNING *
      ) ${terminalDelivery} SELECT state FROM changed
    `,[who.tenant,who.actor,id,this.now(),status.state,'summary' in status?status.summary:null,externalId]);
  }
  async claimRecoveryProbe(who:Principal,id:string){
    const {rows}=await this.database.query<{allowed:boolean}>(`
      WITH active AS (
        SELECT id FROM rundo_tasks WHERE ${scoped} AND state IN ('submitting','running','cancel_requested')
      ), claimed AS (
        UPDATE rundo_recovery_delays d SET next_at=$4::bigint+${recoveryWatchdog.claimMs}
        FROM active a WHERE d.task_id=a.id AND d.next_at<=$4::bigint RETURNING d.task_id
      )
      SELECT EXISTS(SELECT 1 FROM claimed) OR EXISTS(
        SELECT 1 FROM active a WHERE NOT EXISTS(SELECT 1 FROM rundo_recovery_delays d WHERE d.task_id=a.id)
      ) AS allowed
    `,[who.tenant,who.actor,id,this.now()]);
    return rows[0]?.allowed===true;
  }
  async deferRecovery(who:Principal,id:string){
    const now=this.now();
    await this.database.query(`
      INSERT INTO rundo_recovery_delays(task_id,failures,next_at) SELECT id,1,$4::bigint+1000 FROM rundo_tasks
      WHERE ${scoped} AND state IN ('submitting','running','cancel_requested')
      ON CONFLICT(task_id) DO UPDATE SET failures=LEAST(rundo_recovery_delays.failures+1,6),
        next_at=$4::bigint+CASE WHEN rundo_recovery_delays.failures+1>=${recoveryWatchdog.failures}
        THEN ${recoveryWatchdog.cooldownMs} ELSE 1000*(1<<rundo_recovery_delays.failures) END
    `,[who.tenant,who.actor,id,now]);
  }
  async clearRecovery(who:Principal,id:string){
    await this.database.query(`DELETE FROM rundo_recovery_delays WHERE task_id IN (SELECT id FROM rundo_tasks WHERE ${scoped})`,
      [who.tenant,who.actor,id]);
  }
  async claimMockSteer(who:Principal,id:string){
    return this.steering?.claim(who,id);
  }
  async settleMockSteer(who:Principal,taskId:string,id:string,state:'acknowledged'|'review',executionId?:string){
    if(this.steering&&executionId)await this.steering.settle(who,taskId,id,executionId,state);
  }
}
