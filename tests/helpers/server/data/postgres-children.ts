import {ChildLeaseMs,ChildLifetimeMs} from '../../../../packages/core/src/index.ts';
import {createHash,randomUUID} from 'node:crypto';
import type {MockChildRequest,Principal} from '../../protocol/preview.ts';
import {Conflict} from './index.ts';
import type {Queryable} from '../../../../packages/db/src/postgres/queryable.ts';


export const postgresChildrenMigration=`
  CREATE TABLE IF NOT EXISTS rundo_task_children(
    task_id text PRIMARY KEY REFERENCES rundo_tasks(id),parent_id text NOT NULL REFERENCES rundo_tasks(id),
    root_id text NOT NULL REFERENCES rundo_tasks(id),request_id text NOT NULL,depth integer NOT NULL CHECK(depth BETWEEN 1 AND 2),
    expires_at bigint NOT NULL,deadline bigint NOT NULL CHECK(expires_at<=deadline),
    UNIQUE(parent_id,request_id)
  );
  ALTER TABLE rundo_task_children ADD COLUMN IF NOT EXISTS artifact_ids text[] NOT NULL DEFAULT '{}'::text[]
    CHECK(cardinality(artifact_ids)<=8);
  CREATE INDEX IF NOT EXISTS rundo_task_children_root ON rundo_task_children(root_id);
  CREATE INDEX IF NOT EXISTS rundo_task_children_expiry ON rundo_task_children(expires_at);
  CREATE OR REPLACE FUNCTION rundo_cascade_child_stop() RETURNS trigger LANGUAGE plpgsql AS $cascade$
  BEGIN
    -- Updating direct children triggers the same action at the next level.
    -- Root-to-leaf locking avoids racing child creation against parent shutdown.
    WITH changed AS (
      UPDATE rundo_tasks t SET cancel_pending=true,state=CASE WHEN t.state='queued' THEN 'cancelled'
        WHEN t.state='running' THEN 'cancel_requested' ELSE t.state END
      FROM rundo_task_children c WHERE c.task_id=t.id AND c.parent_id=NEW.id
        AND t.tenant=NEW.tenant AND t.actor=NEW.actor AND t.state IN ('queued','submitting','running','cancel_requested')
        AND NOT t.cancel_pending
      RETURNING t.id,t.state
    ), withdrawn AS (
      UPDATE rundo_approvals a SET state='withdrawn' FROM changed c
        WHERE a.task_id=c.id AND a.state='pending' AND c.state='cancelled'
    ), clear_delay AS (
      DELETE FROM rundo_recovery_delays d USING changed c WHERE d.task_id=c.id AND c.state='cancelled'
    )
    INSERT INTO rundo_task_receipts SELECT id||':terminal',id,'terminal',state FROM changed WHERE state='cancelled'
      ON CONFLICT DO NOTHING;
    RETURN NEW;
  END;
  $cascade$;
  CREATE OR REPLACE TRIGGER rundo_task_child_stop AFTER UPDATE OF state,cancel_pending ON rundo_tasks
    FOR EACH ROW WHEN ((NEW.cancel_pending AND NOT OLD.cancel_pending) OR
      (NEW.state IN ('succeeded','failed','cancelled') AND OLD.state IS DISTINCT FROM NEW.state))
    EXECUTE FUNCTION rundo_cascade_child_stop();

  DROP FUNCTION IF EXISTS rundo_spawn_preview_child(text,text,text,text,text,text,text,text,text,bigint);
  CREATE OR REPLACE FUNCTION rundo_spawn_preview_child(
    p_tenant text,p_actor text,p_parent text,p_request text,p_text text,p_driver text,p_id text,p_approval text,
    p_digest text,p_now bigint,p_artifacts text[]
  ) RETURNS TABLE(outcome text,child_id text) LANGUAGE plpgsql AS $spawn$
  DECLARE
    parent_task rundo_tasks%ROWTYPE;
    parent_link rundo_task_children%ROWTYPE;
    root_task text;
    depth_value integer;
    prior_id text;
    prior_text text;
    prior_artifacts text[];
  BEGIN
    SELECT c.* INTO parent_link FROM rundo_task_children c WHERE c.task_id=p_parent;
    root_task:=COALESCE(parent_link.root_id,p_parent);
    depth_value:=COALESCE(parent_link.depth,0)+1;
    -- Serialize the lifetime budget across siblings. Lock the parent after its root.
    PERFORM 1 FROM rundo_tasks t WHERE t.id=root_task AND t.tenant=p_tenant AND t.actor=p_actor FOR UPDATE;
    IF NOT FOUND THEN RETURN QUERY SELECT 'missing'::text,NULL::text;RETURN;END IF;
    SELECT t.* INTO parent_task FROM rundo_tasks t
      WHERE t.id=p_parent AND t.tenant=p_tenant AND t.actor=p_actor AND t.driver_id=p_driver AND NOT t.external_source
      FOR UPDATE;
    IF NOT FOUND THEN RETURN QUERY SELECT 'missing'::text,NULL::text;RETURN;END IF;
    SELECT t.id,t.text,c.artifact_ids INTO prior_id,prior_text,prior_artifacts FROM rundo_task_children c JOIN rundo_tasks t ON t.id=c.task_id
      WHERE c.parent_id=p_parent AND c.request_id=p_request;
    IF FOUND THEN
      IF prior_text=p_text AND prior_artifacts=p_artifacts THEN RETURN QUERY SELECT 'duplicate'::text,prior_id;
      ELSE RETURN QUERY SELECT 'conflict'::text,NULL::text;END IF;
      RETURN;
    END IF;
    SELECT c.* INTO parent_link FROM rundo_task_children c WHERE c.task_id=p_parent;
    IF parent_task.state<>'running' OR parent_task.cancel_pending OR parent_link.expires_at<=p_now THEN
      RETURN QUERY SELECT 'inactive'::text,NULL::text;RETURN;
    END IF;
    IF depth_value>2 THEN RETURN QUERY SELECT 'depth'::text,NULL::text;RETURN;END IF;
    IF (SELECT count(*) FROM rundo_task_children WHERE root_id=root_task)>=8 THEN
      RETURN QUERY SELECT 'capacity'::text,NULL::text;RETURN;
    END IF;
    -- Only artifacts owned by this parent or explicitly passed to it can
    -- extend the grant. Existing references are bound in the same transaction.
    IF cardinality(p_artifacts)>0 THEN
      IF cardinality(p_artifacts)<>(
        SELECT count(*) FROM rundo_artifacts a JOIN rundo_tasks t ON t.id=a.task_id
        WHERE a.id=ANY(p_artifacts) AND t.tenant=p_tenant AND t.actor=p_actor
          AND (a.task_id=p_parent OR a.id=ANY(parent_link.artifact_ids))
      ) THEN RETURN QUERY SELECT 'artifact'::text,NULL::text;RETURN;END IF;
    END IF;
    INSERT INTO rundo_tasks(id,tenant,actor,channel,installation,thread,text,driver_id)
      VALUES(p_id,p_tenant,p_actor,parent_task.channel,parent_task.installation,parent_task.thread,p_text,p_driver);
    INSERT INTO rundo_task_children(task_id,parent_id,root_id,request_id,depth,expires_at,deadline,artifact_ids)
      VALUES(p_id,p_parent,root_task,p_request,depth_value,LEAST(p_now+${ChildLeaseMs},parent_link.expires_at),
        LEAST(p_now+${ChildLifetimeMs},parent_link.deadline),p_artifacts);
    INSERT INTO rundo_approvals VALUES(p_approval,p_id,p_digest,p_now+900000,'pending');
    RETURN QUERY SELECT 'created'::text,p_id;
  END;
  $spawn$;
`;

const errors:Record<string,string>={inactive:'父任务尚未运行、正在停止或租约已到期',depth:'超过子任务最大深度',
  capacity:'超过会话树子任务总数',artifact:'产物不在父任务授权范围内',conflict:'子任务请求标识已用于不同请求'};
type Child={id:string;depth:number;state:string;approvalState:string};
export class PostgresChildren {
  private readonly db:Queryable;
  private readonly now:()=>number;
  constructor(db:Queryable,now=Date.now){this.db=db;this.now=now;}
  async spawn(who:Principal,parent:string,input:MockChildRequest,driver:string){
    const refs=(input.artifactRefs??[]).map(ref=>ref.slice('artifact://'.length)).sort();
    const id=randomUUID(),approval=randomUUID();
    const digest=createHash('sha256').update(JSON.stringify(['start',who.tenant,who.actor,id,driver,input.prompt,refs])).digest('hex');
    const {rows}=await this.db.query<{outcome:string;child_id:string|null}>(
      'SELECT * FROM rundo_spawn_preview_child($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [who.tenant,who.actor,parent,input.requestId,input.prompt,driver,id,approval,digest,this.now(),refs]);
    const result=rows[0];if(result?.outcome==='missing')return undefined;
    if(result?.child_id&&(result.outcome==='created'||result.outcome==='duplicate'))
      return {id:result.child_id,duplicate:result.outcome==='duplicate'};
    if(result&&Object.hasOwn(errors,result.outcome))throw new Conflict(errors[result.outcome]);
    throw Error('无法保存 PostgreSQL 子任务');
  }
  async inputs(who:Principal,id:string){
    const scope=[who.tenant,who.actor,id];
    if(!(await this.db.query('SELECT 1 FROM rundo_tasks WHERE tenant=$1 AND actor=$2 AND id=$3',scope)).rows.length)
      return undefined;
    const {rows}=await this.db.query<{ref:string;name:string;bytes:number}>(`
      SELECT 'artifact://'||a.id AS ref,a.name,a.bytes FROM rundo_task_children c
      JOIN rundo_tasks child ON child.id=c.task_id JOIN rundo_artifacts a ON a.id=ANY(c.artifact_ids)
      JOIN rundo_tasks owner ON owner.id=a.task_id AND owner.tenant=child.tenant AND owner.actor=child.actor
      WHERE child.tenant=$1 AND child.actor=$2 AND child.id=$3 ORDER BY a.id
    `,scope);
    return rows;
  }
  async list(who:Principal,id:string){
    if(!(await this.db.query('SELECT 1 FROM rundo_tasks WHERE tenant=$1 AND actor=$2 AND id=$3',[who.tenant,who.actor,id])).rows.length)
      return undefined;
    const {rows}=await this.db.query<Child>(`
      SELECT t.id,c.depth,t.state,a.state AS "approvalState" FROM rundo_task_children c
      JOIN rundo_tasks t ON t.id=c.task_id JOIN rundo_approvals a ON a.task_id=t.id
      WHERE c.parent_id=$3 AND t.tenant=$1 AND t.actor=$2 ORDER BY t.id
    `,[who.tenant,who.actor,id]);return rows;
  }
  async renew(who:Principal,id:string){
    const args=[who.tenant,who.actor,id,this.now()];
    const {rows}=await this.db.query<{expiresAt:string|number}>(`
      UPDATE rundo_task_children c SET expires_at=LEAST($4::bigint+${ChildLeaseMs},c.deadline,
        (SELECT p.expires_at FROM rundo_task_children p WHERE p.task_id=c.parent_id))
      FROM rundo_tasks t WHERE t.id=c.task_id AND t.tenant=$1 AND t.actor=$2 AND t.id=$3
        AND c.expires_at>$4 AND NOT t.cancel_pending AND t.state IN ('queued','submitting','running')
      RETURNING c.expires_at AS "expiresAt"
    `,args);
    const [renewed]=rows;
    if(renewed)return {expiresAt:Number(renewed.expiresAt)};
    const exists=await this.db.query(`SELECT 1 FROM rundo_task_children c JOIN rundo_tasks t ON t.id=c.task_id
      WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3`,args.slice(0,3));
    if(exists.rows.length)throw new Conflict('子任务租约不可续期');
    return undefined;
  }
  async expire(){
    const now=this.now();
    const {rows}=await this.db.query<{id:string}>(`
      SELECT t.id FROM rundo_task_children c JOIN rundo_tasks t ON t.id=c.task_id
      WHERE c.expires_at<=$1 AND NOT t.cancel_pending AND t.state IN ('queued','submitting','running')
      ORDER BY c.depth,c.expires_at,t.id LIMIT 25
    `,[now]);
    for(const {id} of rows){
      await this.db.query(`
        WITH changed AS (
          UPDATE rundo_tasks t SET cancel_pending=true,state=CASE WHEN t.state='queued' THEN 'cancelled'
            WHEN t.state='running' THEN 'cancel_requested' ELSE t.state END
          FROM rundo_task_children c WHERE c.task_id=t.id AND t.id=$1 AND c.expires_at<=$2
            AND NOT t.cancel_pending AND t.state IN ('queued','submitting','running') RETURNING t.id,t.state
        ), withdrawn AS (
          UPDATE rundo_approvals a SET state='withdrawn' FROM changed x WHERE a.task_id=x.id AND a.state='pending'
            AND x.state='cancelled'
        ) INSERT INTO rundo_task_receipts SELECT id||':terminal',id,'terminal',state FROM changed WHERE state='cancelled'
            ON CONFLICT DO NOTHING
      `,[id,now]);
    }
  }
}
