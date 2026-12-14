import type {DatabaseSync} from 'node:sqlite';
import {activityPage,activityParts,webSubjectRange,type ActivityCursor,type ActivityLane,type ActivityRow} from './activity.ts';
export type {ActivityCursor,ActivityLane} from './activity.ts';
import type {Principal,RunState} from '@rundo/protocol';
import type {Approval,RuntimeExternalSources} from './types.ts';
import {handoffInboxFilter} from './handoff.ts';

/** An index, never an authority. No prompts or outputs. All lookups still rejoin the
 * source rows before returning work. The migration and backfill are one transaction.
 * 0 live control, 1 waiting for approval/plan, 2 ready, 3 history. */
const projection=`SELECT t.id AS task_id,t.tenant,t.actor,t.driver_id,a.expires_at,t.retry_at,
  CASE WHEN t.state IN ('submitting','running','cancel_requested') THEN 0
    WHEN t.state='queued' AND (a.state='pending' OR EXISTS(
      SELECT 1 FROM runtime_plan_drafts p WHERE p.task_id=t.id AND p.state='pending')) THEN 1
    WHEN t.state='queued' AND a.state='approved' THEN 2 ELSE 3 END AS lane,
  CASE WHEN t.state='queued' AND a.state='approved' THEN COALESCE(
    (SELECT p.revision FROM runtime_local_prompts p WHERE p.task_id=t.id),
    (SELECT s.revision FROM runtime_acp_selections s WHERE s.task_id=t.id)) END AS revision,
  (SELECT n.workspace FROM runtime_session_nodes n WHERE n.task_id=t.id) AS workspace,
  (t.channel='web' AND t.installation='runtime') AS web,
  CASE WHEN t.channel='web' AND t.installation='runtime' THEN '' ELSE t.channel||':'||t.installation END AS source_key
  FROM runtime_tasks t JOIN runtime_approvals a ON a.task_id=t.id`;
const columns='(task_id,tenant,actor,driver_id,expires_at,retry_at,lane,revision,workspace,web,source_key)';
// SQLite needs an explicit WHERE even for INSERT ... SELECT over the complete
// table, otherwise ON CONFLICT is ambiguous with the join in the projection.
const refresh=(key?:string)=>`INSERT INTO runtime_work_index ${columns} ${projection} WHERE ${key?'t.id='+key:'1'}
  ON CONFLICT(task_id) DO UPDATE SET tenant=excluded.tenant,actor=excluded.actor,driver_id=excluded.driver_id,
    expires_at=excluded.expires_at,retry_at=excluded.retry_at,lane=excluded.lane,revision=excluded.revision,
    workspace=excluded.workspace,web=excluded.web,source_key=excluded.source_key
    WHERE (tenant,actor,driver_id,expires_at,retry_at,lane,revision,workspace,web,source_key)
      IS NOT (excluded.tenant,excluded.actor,excluded.driver_id,excluded.expires_at,excluded.retry_at,excluded.lane,
        excluded.revision,excluded.workspace,excluded.web,excluded.source_key);`;
export function installWorkIndex(db:DatabaseSync){
  db.exec('SAVEPOINT rundo_work_index');
  try{
    db.exec(`CREATE TABLE IF NOT EXISTS runtime_work_index(
      task_id TEXT PRIMARY KEY REFERENCES runtime_tasks(id) ON DELETE CASCADE,
      tenant TEXT NOT NULL,actor TEXT NOT NULL,driver_id TEXT NOT NULL,expires_at INTEGER NOT NULL,
      retry_at INTEGER NOT NULL,lane INTEGER NOT NULL CHECK(lane BETWEEN 0 AND 3),revision TEXT,
      workspace TEXT,web INTEGER NOT NULL DEFAULT 0,source_key TEXT NOT NULL DEFAULT ''
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS runtime_work_due ON runtime_work_index(driver_id,lane,expires_at,task_id) WHERE lane IN (1,2);
    CREATE INDEX IF NOT EXISTS runtime_work_expiry ON runtime_work_index(driver_id,expires_at,task_id) WHERE lane IN (1,2);
    CREATE INDEX IF NOT EXISTS runtime_work_registration ON runtime_work_index(driver_id,revision,expires_at,task_id) WHERE lane=2;
    CREATE INDEX IF NOT EXISTS runtime_work_control ON runtime_work_index(driver_id,retry_at,task_id) WHERE lane=0;
    CREATE INDEX IF NOT EXISTS runtime_workspace_writer ON runtime_tasks(tenant,actor,state,id)
      WHERE state IN ('submitting','running','cancel_requested');
    CREATE TABLE IF NOT EXISTS runtime_web_subjects(
      task_id TEXT PRIMARY KEY REFERENCES runtime_tasks(id) ON DELETE CASCADE,
      start_pos INTEGER NOT NULL CHECK(start_pos>0),size INTEGER NOT NULL CHECK(size BETWEEN 1 AND 42)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS runtime_index_versions(name TEXT PRIMARY KEY) WITHOUT ROWID;`);
    const upgrade=db.prepare("INSERT OR IGNORE INTO runtime_index_versions VALUES('work-v3')").run().changes;
    if(upgrade&&!db.prepare("SELECT 1 FROM pragma_table_info('runtime_work_index') WHERE name='workspace'").get()){
      db.exec(`ALTER TABLE runtime_work_index ADD COLUMN workspace TEXT;
        ALTER TABLE runtime_work_index ADD COLUMN web INTEGER NOT NULL DEFAULT 0;`);
    }
    if(upgrade){
      if(!db.prepare("SELECT 1 FROM pragma_table_info('runtime_work_index') WHERE name='source_key'").get())
        db.exec("ALTER TABLE runtime_work_index ADD COLUMN source_key TEXT NOT NULL DEFAULT ''");
      db.exec(`DROP INDEX IF EXISTS runtime_work_scope;
        DROP INDEX IF EXISTS runtime_work_web;
        DROP INDEX IF EXISTS runtime_work_owner;`);
      // Fill once, before the two full-history indexes are sorted and built.
      // The upsert avoids rewriting unchanged rows on upgrade.
      db.exec(refresh());
    }
    // Scan backwards. Most new tasks have increasing deadlines, so an ascending
    // deadline key lets SQLite fill the rightmost page rather than splitting the leftmost.
    db.exec(`CREATE INDEX IF NOT EXISTS runtime_work_owner
        ON runtime_work_index(tenant,actor,driver_id,source_key,lane DESC,expires_at,task_id DESC);
      CREATE INDEX IF NOT EXISTS runtime_work_scope
        ON runtime_work_index(tenant,actor,driver_id,workspace,source_key,lane DESC,expires_at,task_id);`);
    for(const [name,event,table,key] of [
      ['new','INSERT','runtime_approvals','NEW.task_id'],
      ['approval','UPDATE OF state,expires_at','runtime_approvals','NEW.task_id'],
      ['task','UPDATE OF state,tenant,actor,driver_id,channel,installation','runtime_tasks','NEW.id'],
      ['node_add','INSERT','runtime_session_nodes','NEW.task_id'],
      ['node_change','UPDATE OF workspace','runtime_session_nodes','NEW.task_id'],
      ['node_remove','DELETE','runtime_session_nodes','OLD.task_id'],
      ['plan_add','INSERT','runtime_plan_drafts','NEW.task_id'],
      ['plan_change','UPDATE OF state','runtime_plan_drafts','NEW.task_id'],
      ['plan_remove','DELETE','runtime_plan_drafts','OLD.task_id'],
      ['pin_add','INSERT','runtime_local_prompts','NEW.task_id'],
      ['pin_change','UPDATE OF revision','runtime_local_prompts','NEW.task_id'],
      ['pin_remove','DELETE','runtime_local_prompts','OLD.task_id'],
      ['model_add','INSERT','runtime_acp_selections','NEW.task_id'],
      ['model_change','UPDATE OF revision','runtime_acp_selections','NEW.task_id'],
      ['model_remove','DELETE','runtime_acp_selections','OLD.task_id'],
    ] as const){
      if(upgrade)db.exec(`DROP TRIGGER IF EXISTS runtime_work_${name}`);
      db.exec(`CREATE TRIGGER IF NOT EXISTS runtime_work_${name} AFTER ${event} ON ${table}
        BEGIN ${refresh(key)} END;`);
    }
    db.exec(`CREATE TRIGGER IF NOT EXISTS runtime_work_recovery AFTER UPDATE OF retry_at ON runtime_tasks
      WHEN OLD.retry_at<>NEW.retry_at BEGIN
        UPDATE runtime_work_index SET retry_at=NEW.retry_at WHERE task_id=NEW.id;
      END;
      CREATE TRIGGER IF NOT EXISTS runtime_work_delete AFTER DELETE ON runtime_tasks
        BEGIN DELETE FROM runtime_work_index WHERE task_id=OLD.id; END;
      CREATE TRIGGER IF NOT EXISTS runtime_work_discard AFTER DELETE ON runtime_approvals
        BEGIN DELETE FROM runtime_work_index WHERE task_id=OLD.task_id; END;`);
    db.exec('RELEASE rundo_work_index');
  }catch(e){db.exec('ROLLBACK TO rundo_work_index; RELEASE rundo_work_index');throw e;}
}

export type WorkRow=Readonly<{id:string;state:RunState;channel:string;cancelPending:number;approvalState:Approval['state'];planPending?:number}>;
export function workRows(db:DatabaseSync,who:Principal,driverId:string,sources:RuntimeExternalSources,
  handoffOnly:boolean,workspace?:string,desktop=false){
  if(desktop&&!workspace)throw Error('未指定桌面工作区');
  const routes:[string,string][]=[['web','runtime']];
  if(!desktop)for(const channel of ['slack','feishu','telegram','dingtalk'] as const){
    const installation=sources[channel];
    if(installation)routes.push([channel,installation]);
  }
  const limit=desktop?40:64,order=workspace?'DESC':'ASC';
  const merge=routes.length>1;
  const args:(string|number)[]=[];
  // Each installation has its own ordered range. Top N from each range is
  // sufficient for global top N. Recheck the original source before limiting.
  const queries=routes.map(([channel,installation])=>{
    args.push(who.tenant,who.actor,driverId,channel==='web'?'':channel+':'+installation,channel,installation);
    if(workspace)args.push(workspace);
    args.push(limit);
    const sql=`SELECT t.id,t.state,t.channel,t.cancel_pending AS cancelPending,a.state AS approvalState,
        CASE WHEN t.state='queued' AND a.state='approved' THEN EXISTS(
          SELECT 1 FROM runtime_plan_drafts p WHERE p.task_id=t.id AND p.state='pending') ELSE 0 END AS planPending
        ${merge?',w.lane,w.expires_at':''}
      FROM runtime_work_index w INDEXED BY ${workspace?'runtime_work_scope':'runtime_work_owner'}
      CROSS JOIN runtime_tasks t ON t.id=w.task_id AND t.tenant=w.tenant AND t.actor=w.actor AND t.driver_id=w.driver_id
      CROSS JOIN runtime_approvals a ON a.task_id=t.id
      WHERE w.tenant=? AND w.actor=? AND w.driver_id=? AND w.source_key=? AND t.channel=? AND t.installation=?
        ${desktop?"AND t.thread='direct'":''}
        ${workspace?`AND w.workspace=? AND EXISTS(SELECT 1 FROM runtime_session_nodes n WHERE n.task_id=t.id AND n.workspace=w.workspace ${desktop?'AND n.parent_id IS NULL':''})`:''}
        ${handoffOnly?`AND ${handoffInboxFilter('runtime_')}`:''}
      ORDER BY w.lane,w.expires_at DESC,w.task_id ${order} LIMIT ?`;
    return merge?`SELECT * FROM (${sql})`:sql;
  });
  const query=merge?`SELECT id,state,channel,cancelPending,approvalState,planPending FROM (${queries.join(' UNION ALL ')})
    ORDER BY lane,expires_at DESC,id ${order} LIMIT ${limit}`:queries[0]!;
  return db.prepare(query).all(...args) as unknown as WorkRow[];
}

export function indexWebSubject(db:DatabaseSync,id:string,prompt:string,request:string,bodyLength:number){
  const range=webSubjectRange(prompt,request,bodyLength);
  if(range)db.prepare('INSERT INTO runtime_web_subjects VALUES(?,?,?)').run(id,range.start,range.size);
}

/** Seek over the owner's own index. All filters, including active read and input
 * reviews, run before the page limit. A cursor carries no authority. */
export function webActivityPage(db:DatabaseSync,who:Principal,driver:string,workspace:string|undefined,
  lane:ActivityLane,now:number,reads:readonly string[],cursor?:ActivityCursor,titles=false,handoffDriver?:string){
  if(reads.length>8||!Number.isSafeInteger(now)||now<0)throw Error('无效活动请求');
  const reading=reads.length?`t.id IN (${reads.map(()=>'?').join(',')})`:'0';
  const pending=`EXISTS(SELECT 1 FROM runtime_followups f WHERE f.task_id=t.id AND f.run_id=t.external_id
      AND f.state='pending' AND f.expires_at>MAX(?,(SELECT watermark FROM runtime_followup_clock WHERE singleton=1)))`;
  const attention=`CASE WHEN w.lane=1 THEN CASE WHEN a.state='pending' THEN 'task' ELSE 'plan' END
      WHEN w.lane=0 AND t.state='running' AND NOT t.cancel_pending THEN
        CASE WHEN ${reading} THEN 'read' WHEN ${pending} THEN 'followup' END END`;
  const lanes=activityParts(lane,cursor);
  const fields: (string|number)[]=[];
  // Each (driver,lane) seeks independently. A successor needs its own
  // approval and verified lineage. Routine child progress stays on the root.
  const drivers=handoffDriver&&handoffDriver!==driver?[driver,handoffDriver]:[driver];
  const branches=drivers.flatMap(current=>lanes.map(part=>{
    const handoff=current!==driver;
    const seek=cursor?.lane===part;
    const live=part===0;
    const query=`SELECT t.id,t.state,t.cancel_pending AS cancelPending,w.lane,w.expires_at AS expires,
        ${handoff?1:0} AS handoff,n.parent_id IS NOT NULL AS child,
        ${live?attention:part===1?"CASE WHEN a.state='pending' THEN 'task' ELSE 'plan' END":'NULL'} AS attention,
        (SELECT at FROM runtime_timeline WHERE task_id=t.id AND kind='task' AND state='queued') AS created
        ${titles?`,(SELECT substr(t.text,s.start_pos,s.size) FROM runtime_web_subjects s
          WHERE s.task_id=t.id AND n.parent_id IS NULL AND t.thread='direct') AS subject`:''}
      FROM runtime_work_index w INDEXED BY ${workspace?'runtime_work_scope':'runtime_work_owner'}
      CROSS JOIN runtime_tasks t ON t.id=w.task_id AND t.tenant=w.tenant AND t.actor=w.actor AND t.driver_id=w.driver_id
      CROSS JOIN runtime_approvals a ON a.task_id=t.id
      CROSS JOIN runtime_session_nodes n ON n.task_id=t.id
      WHERE w.tenant=? AND w.actor=? AND w.driver_id=? AND w.lane=? AND w.web=1 AND w.source_key=''
        AND t.channel='web' AND t.installation='runtime'
        ${workspace?'AND w.workspace=? AND n.workspace=w.workspace':''}
        ${lane==='attention'?'':'AND n.parent_id IS NULL'}
        ${handoff?`AND ${handoffInboxFilter('runtime_')}`:''}
        ${live?lane==='running'?'AND attention IS NULL':'AND attention IS NOT NULL':''}
        ${seek?'AND (w.expires_at,w.task_id)<(?,?)':''}
      ORDER BY w.expires_at DESC,w.task_id DESC LIMIT 41`;
    if(live)fields.push(...reads,now);
    fields.push(who.tenant,who.actor,current,part);
    if(workspace)fields.push(workspace);
    if(seek)fields.push(cursor.expires,cursor.id);
    return `SELECT * FROM (${query})`;
  }));
  const rows=branches.length?db.prepare(branches.join(' UNION ALL ')+' ORDER BY lane,expires DESC,id DESC LIMIT 41')
    .all(...fields) as unknown as ActivityRow[]:[];
  return activityPage(rows,lane,titles);
}
