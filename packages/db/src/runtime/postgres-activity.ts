import type {Principal} from '@rundo/protocol';
import {activityPage,activityParts,type ActivityCursor,type ActivityLane,type ActivityRow} from './activity.ts';
import type {RuntimePostgres} from './postgres.ts';
import type {RuntimeExternalSources} from './types.ts';
import type {WorkRow} from './work-index.ts';
import {handoffInboxFilter} from './handoff.ts';

type Db=Pick<RuntimePostgres,'query'>;
const registration=(id:string)=>`COALESCE(
  (SELECT p.revision FROM rundo_runtime_local_prompts p WHERE p.task_id=${id}),
  (SELECT s.revision FROM rundo_runtime_acp_selections s WHERE s.task_id=${id}))`;
const target=`rundo_runtime_work_index(task_id,tenant,actor,driver_id,workspace,web,expires_at,lane,revision)`;
const projection=`SELECT t.id,t.tenant,t.actor,t.driver_id,n.workspace,
    t.channel='web' AND t.installation='runtime',a.expires_at,
    CASE WHEN t.state IN ('submitting','running','cancel_requested') THEN 0
      WHEN t.state='queued' AND a.state='pending' THEN 1
      WHEN t.state='queued' AND a.state='approved' THEN 2 ELSE 3 END,
    CASE WHEN t.state='queued' AND a.state='approved' THEN ${registration('t.id')} END
  FROM rundo_runtime_tasks t
  JOIN rundo_runtime_approvals a ON a.task_id=t.id
  LEFT JOIN rundo_runtime_task_workspaces n ON n.task_id=t.id`;

/** Metadata only. Maintain the read index atomically, including writes from
 * older clients. Never use it to authorize, start, or disclose a task. */
export const postgresActivityMigration=`
CREATE TABLE IF NOT EXISTS rundo_runtime_work_index(
  task_id text PRIMARY KEY REFERENCES rundo_runtime_tasks(id) ON DELETE CASCADE,
  tenant text NOT NULL,actor text NOT NULL,driver_id text NOT NULL,workspace text,
  web boolean NOT NULL,expires_at bigint NOT NULL,lane smallint NOT NULL CHECK(lane BETWEEN 0 AND 3),revision text
);
DO $upgrade$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='rundo_runtime_work_index'::regclass
    AND attname='revision' AND NOT attisdropped) THEN
    ALTER TABLE rundo_runtime_work_index ADD COLUMN revision text;
    UPDATE rundo_runtime_work_index w SET revision=${registration('w.task_id')} WHERE lane=2;
  END IF;
END
$upgrade$;
CREATE INDEX IF NOT EXISTS rundo_runtime_work_expiry ON rundo_runtime_work_index(
  driver_id,expires_at,task_id) WHERE lane IN (1,2);
CREATE INDEX IF NOT EXISTS rundo_runtime_work_registration ON rundo_runtime_work_index(
  tenant,actor,driver_id,workspace,revision,expires_at,task_id) WHERE lane=2;
CREATE INDEX IF NOT EXISTS rundo_runtime_owner_activity ON rundo_runtime_work_index(
  tenant,actor,driver_id,workspace,lane,expires_at DESC,task_id DESC);
CREATE INDEX IF NOT EXISTS rundo_runtime_web_activity ON rundo_runtime_work_index(
  tenant,actor,driver_id,workspace,lane,expires_at DESC,task_id DESC) WHERE web;
CREATE TABLE IF NOT EXISTS rundo_runtime_web_subjects(
  task_id text PRIMARY KEY REFERENCES rundo_runtime_tasks(id) ON DELETE CASCADE,
  start_pos integer NOT NULL CHECK(start_pos>0),size integer NOT NULL CHECK(size BETWEEN 1 AND 42)
);
CREATE OR REPLACE FUNCTION rundo_runtime_refresh_index() RETURNS trigger LANGUAGE plpgsql AS $activity$
DECLARE affected text;
BEGIN
  IF TG_TABLE_NAME='rundo_runtime_tasks' THEN affected:=NEW.id;
  ELSIF TG_OP='DELETE' THEN affected:=OLD.task_id;
  ELSE affected:=NEW.task_id;
  END IF;
  IF TG_TABLE_NAME='rundo_runtime_task_workspaces' THEN
    UPDATE rundo_runtime_work_index SET workspace=CASE WHEN TG_OP='DELETE' THEN NULL ELSE NEW.workspace END
      WHERE task_id=affected AND workspace IS DISTINCT FROM CASE WHEN TG_OP='DELETE' THEN NULL ELSE NEW.workspace END;
  ELSIF TG_TABLE_NAME IN ('rundo_runtime_local_prompts','rundo_runtime_acp_selections') THEN
    UPDATE rundo_runtime_work_index SET revision=${registration('affected')} WHERE task_id=affected AND lane=2;
  ELSIF TG_TABLE_NAME='rundo_runtime_approvals' AND TG_OP='DELETE' THEN
    DELETE FROM rundo_runtime_work_index WHERE task_id=affected;
  ELSE
    INSERT INTO ${target} ${projection} WHERE t.id=affected
    ON CONFLICT(task_id) DO UPDATE SET tenant=excluded.tenant,actor=excluded.actor,driver_id=excluded.driver_id,
      workspace=excluded.workspace,web=excluded.web,expires_at=excluded.expires_at,lane=excluded.lane,
      revision=excluded.revision;
  END IF;
  RETURN NULL;
END
$activity$;
DROP TRIGGER IF EXISTS rundo_runtime_index_task ON rundo_runtime_tasks;
CREATE TRIGGER rundo_runtime_index_task AFTER UPDATE OF state,tenant,actor,driver_id,channel,installation
  ON rundo_runtime_tasks FOR EACH ROW EXECUTE FUNCTION rundo_runtime_refresh_index();
DROP TRIGGER IF EXISTS rundo_runtime_index_approval ON rundo_runtime_approvals;
CREATE TRIGGER rundo_runtime_index_approval AFTER INSERT OR UPDATE OF state,expires_at OR DELETE
  ON rundo_runtime_approvals FOR EACH ROW EXECUTE FUNCTION rundo_runtime_refresh_index();
DROP TRIGGER IF EXISTS rundo_runtime_index_workspace ON rundo_runtime_task_workspaces;
CREATE TRIGGER rundo_runtime_index_workspace AFTER INSERT OR UPDATE OF workspace OR DELETE
  ON rundo_runtime_task_workspaces FOR EACH ROW EXECUTE FUNCTION rundo_runtime_refresh_index();
DROP TRIGGER IF EXISTS rundo_runtime_index_prompt ON rundo_runtime_local_prompts;
CREATE TRIGGER rundo_runtime_index_prompt AFTER INSERT OR UPDATE OF revision OR DELETE
  ON rundo_runtime_local_prompts FOR EACH ROW EXECUTE FUNCTION rundo_runtime_refresh_index();
DROP TRIGGER IF EXISTS rundo_runtime_index_selection ON rundo_runtime_acp_selections;
CREATE TRIGGER rundo_runtime_index_selection AFTER INSERT OR UPDATE OF revision OR DELETE
  ON rundo_runtime_acp_selections FOR EACH ROW EXECUTE FUNCTION rundo_runtime_refresh_index();
INSERT INTO ${target} ${projection}
  WHERE NOT EXISTS(SELECT 1 FROM rundo_runtime_work_index)
  ON CONFLICT(task_id) DO NOTHING;`;

// All identifying fields come from the authoritative rows. The subquery
// constrains the working set without placing an unsafe limit before filtering.
const joins=`FROM rundo_runtime_work_index w JOIN rundo_runtime_tasks t
    ON t.id=w.task_id AND t.tenant=w.tenant AND t.actor=w.actor AND t.driver_id=w.driver_id
  JOIN rundo_runtime_approvals a ON a.task_id=t.id`;
const checkedWorkspace=`JOIN rundo_runtime_task_workspaces n ON n.task_id=t.id AND n.workspace=w.workspace`;
const web=`w.web AND t.channel='web' AND t.installation='runtime'`;
export async function postgresInbox(db:Db,who:Principal,driverId:string,sources:RuntimeExternalSources,
  handoffOnly:boolean,workspace?:string){
  const webOnly=!sources.slack&&!sources.feishu&&!sources.telegram&&!sources.dingtalk;
  const scope=workspace?'AND w.workspace=$4':'';
  const args=[who.tenant,who.actor,driverId,workspace??null];
  const filter=webOnly?web:`((t.channel='web' AND t.installation='runtime') OR (t.channel='slack' AND t.installation=$5)
      OR (t.channel='feishu' AND t.installation=$6) OR (t.channel='telegram' AND t.installation=$7) OR (t.channel='dingtalk' AND t.installation=$8))`;
  const rows=await db.query<WorkRow>(`SELECT t.id,t.state,t.channel,t.cancel_pending::integer AS "cancelPending",a.state AS "approvalState"
    ${joins} ${workspace?checkedWorkspace:''}
    WHERE w.tenant=$1 AND w.actor=$2 AND w.driver_id=$3 ${scope||'AND $4::text IS NULL'} AND ${filter}
      ${handoffOnly?`AND ${handoffInboxFilter('rundo_runtime_')}`:''}
    ORDER BY w.lane,w.expires_at DESC,w.task_id DESC LIMIT 64`,
    webOnly?args:[...args,sources.slack??null,sources.feishu??null,sources.telegram??null,sources.dingtalk??null]);
  return rows.rows;
}

export async function postgresActivityPage(db:Db,who:Principal,driver:string,workspace:string,lane:ActivityLane,
  reads:readonly string[],cursor?:ActivityCursor,titles=false,handoffDriver?:string){
  if(reads.length>8)throw Error('无效活动请求');
  const params:unknown[]=[who.tenant,who.actor,driver,workspace];
  const bind=(value:unknown)=>'$'+params.push(value);
  const drivers=handoffDriver&&handoffDriver!==driver?[{key:'$3',handoff:false},{key:bind(handoffDriver),handoff:true}]:[{key:'$3',handoff:false}];
  const parts=drivers.flatMap(({key,handoff})=>activityParts(lane,cursor).map(part=>{
    const reading=part===0&&reads.length?`t.state='running' AND NOT t.cancel_pending AND t.id=ANY(${bind([...reads])}::text[])`:'false';
    const filter=part===0?`AND ${lane==='running'?'NOT ':''}(${reading})`:'';
    const seek=cursor?.lane===part?`AND (w.expires_at,w.task_id)<(${bind(cursor.expires)}::bigint,${bind(cursor.id)}::text)`:'';
    const attention=lane==='attention'?part===1?"'task'":"'read'":'NULL';
    return `(SELECT t.id,t.state,t.cancel_pending::int AS "cancelPending",w.lane,w.expires_at AS expires,
        ${attention}::text AS attention,${handoff} AS handoff,
        (SELECT at FROM rundo_runtime_timeline WHERE task_id=t.id AND kind='task' AND state='queued') AS created
        ${titles?`,(SELECT substr(t.text,s.start_pos,s.size) FROM rundo_runtime_web_subjects s
          WHERE s.task_id=t.id AND t.thread='direct') AS subject`:''}
      ${joins} ${checkedWorkspace}
      WHERE w.tenant=$1 AND w.actor=$2 AND w.driver_id=${key} AND w.workspace=$4 AND w.lane=${part} AND ${web}
        ${handoff?`AND ${handoffInboxFilter('rundo_runtime_')}`:''}
        ${filter} ${seek}
      ORDER BY w.expires_at DESC,w.task_id DESC LIMIT 41)`;
  }));
  type Row=Omit<ActivityRow,'expires'|'created'>&{expires:string|number;created:string|number|null};
  const rows=parts.length?(await db.query<Row>(
    'SELECT * FROM ('+parts.join(' UNION ALL ')+') AS page ORDER BY lane,expires DESC,id DESC LIMIT 41',params)).rows:[];
  return activityPage(rows.map(row=>({...row,expires:Number(row.expires),created:row.created===null?null:Number(row.created)})),lane,titles);
}
