import type {DatabaseSync} from 'node:sqlite';
import {mockFragmentsMigration} from './mock-fragments.ts';
import {mockScheduleMigration} from './mock-schedule.ts';

const applicationId=0x52554e44,version=13;
const knownTables=new Set(['tasks','approvals','outbox','external_sources','deliveries','task_children',
  'task_trace','child_leases','recovery_delays','mock_devices','mock_device_events','mock_device_offers','mock_device_offer_events','mock_pair_challenges','mock_pair_bindings','mock_device_grants','mock_artifacts','mock_steering','mock_child_inputs','mock_schedules','mock_fragment_groups','mock_fragment_parts','mock_hosted_leases','mock_agent_status','mock_risk_reviews','mock_template_cache','mock_hosted_provisions','mock_channel_controls','mock_github_deliveries','mock_diff_reviews','mock_credential_rehearsals','mock_web_plans','mock_direct_tasks','mock_web_plan_roots','mock_observe_schedules','mock_observe_proposals','mock_web_projects','mock_web_project_context','mock_web_approval_settings','mock_report_annotations','mock_web_agent_preferences','mock_web_composer_defaults','mock_web_depth_settings','mock_web_depth_limits','mock_web_step_settings','mock_web_plan_step_limits','mock_web_action_settings','mock_web_action_budgets','mock_web_watchdog_settings','mock_web_watchdog_roots','mock_web_watchdog_stops','mock_hosted_browser_handoffs','mock_execution_timings']);

knownTables.add('mock_web_agent_declarations');
knownTables.add('mock_workbook_notes');
knownTables.add('mock_hosted_budget_limits');
knownTables.add('mock_steering_reviews');

function inspect(db:DatabaseSync){
  const app=Number(db.prepare('PRAGMA application_id').get()?.application_id);
  const schema=Number(db.prepare('PRAGMA user_version').get()?.user_version);
  if(app===applicationId&&[1,2,3,4,5,6,7,8,9,10,11,12,version].includes(schema))return schema;
  if(app!==0||schema!==0)throw new Error('此数据库不是受支持的 Rundo 账本格式');
  const tables=db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'").all();
  if(tables.some(table=>!knownTables.has(String(table.name))))throw new Error('不能在其他应用的数据库中初始化 Rundo');
  if(tables.some(table=>table.name==='tasks')){
    const fields=new Set(db.prepare('PRAGMA table_info(tasks)').all().map(col=>String(col.name)));
    if(['id','tenant','actor','channel','installation','thread','message_id','text','digest','driver_id','state',
      'external_id','cancel_pending','summary'].some(col=>!fields.has(col)))throw new Error('旧任务表不符合 Rundo 账本结构');
  }
  return 0;
}

export function openLedgerSchema(db:DatabaseSync,now:number,childLeaseMs:number,childLifetimeMs:number){
  // Inspect before enabling WAL so an unrelated file is not changed just by an attempted open.
  db.exec('PRAGMA busy_timeout=5000');
  const prior=inspect(db);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
  if(prior===version)return;
  db.exec('BEGIN IMMEDIATE');
  try{
    const current=inspect(db);
    if(current===0){
      db.exec(`
      CREATE TABLE IF NOT EXISTS tasks(
        id TEXT PRIMARY KEY, tenant TEXT NOT NULL, actor TEXT NOT NULL, channel TEXT NOT NULL,
        installation TEXT NOT NULL, thread TEXT NOT NULL, message_id TEXT NOT NULL, text TEXT NOT NULL,
        digest TEXT NOT NULL, driver_id TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN
          ('queued','submitting','running','cancel_requested','succeeded','failed','cancelled')),
        external_id TEXT, cancel_pending INTEGER NOT NULL DEFAULT 0, summary TEXT,
        UNIQUE(tenant,channel,installation,thread,message_id)
      );
      CREATE TABLE IF NOT EXISTS approvals(
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id), action_digest TEXT NOT NULL,
        expires_at INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected','expired','withdrawn')),
        decided_at INTEGER, decided_by TEXT
      );
      CREATE TABLE IF NOT EXISTS outbox(
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), kind TEXT NOT NULL,
        state TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS external_sources(
        task_id TEXT PRIMARY KEY REFERENCES tasks(id)
      );
      CREATE TABLE IF NOT EXISTS deliveries(
        id TEXT PRIMARY KEY REFERENCES outbox(id), task_id TEXT UNIQUE NOT NULL REFERENCES external_sources(task_id),
        state TEXT NOT NULL, due_at INTEGER NOT NULL, lease_until INTEGER, token TEXT,
        attempts INTEGER NOT NULL DEFAULT 0, receipt TEXT
      );
      CREATE TABLE IF NOT EXISTS task_children(
        task_id TEXT PRIMARY KEY REFERENCES tasks(id),
        parent_id TEXT NOT NULL REFERENCES tasks(id), root_id TEXT NOT NULL REFERENCES tasks(id),
        request_id TEXT NOT NULL, depth INTEGER NOT NULL CHECK(depth BETWEEN 1 AND 2),
        UNIQUE(parent_id,request_id)
      );
      CREATE INDEX IF NOT EXISTS task_children_root ON task_children(root_id);
      CREATE TABLE IF NOT EXISTS child_leases(
        task_id TEXT PRIMARY KEY REFERENCES task_children(task_id),expires_at INTEGER NOT NULL,deadline INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS child_leases_due ON child_leases(expires_at);
      CREATE TABLE IF NOT EXISTS recovery_delays(
        task_id TEXT PRIMARY KEY REFERENCES tasks(id),failures INTEGER NOT NULL,next_at INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS deliveries_due ON deliveries(state,due_at);
      `);
      // Migrate legacy child leases and traces only once, in the same transaction as the version marker.
      db.prepare(`INSERT INTO child_leases SELECT c.task_id,?,? FROM task_children c
        JOIN tasks t ON t.id=c.task_id WHERE t.state IN ('queued','submitting','running','cancel_requested')
        AND NOT EXISTS(SELECT 1 FROM child_leases x WHERE x.task_id=c.task_id)`).run(now+childLeaseMs,now+childLifetimeMs);
      db.exec(`
        CREATE TABLE IF NOT EXISTS task_trace(
          task_id TEXT NOT NULL REFERENCES tasks(id), seq INTEGER NOT NULL,
          kind TEXT NOT NULL CHECK(kind IN ('snapshot','state','approval')),
          state TEXT NOT NULL, PRIMARY KEY(task_id,seq)
        ) WITHOUT ROWID;
        CREATE TRIGGER IF NOT EXISTS trace_task_created AFTER INSERT ON tasks BEGIN
          INSERT INTO task_trace VALUES(NEW.id,1,'state',NEW.state);
        END;
        CREATE TRIGGER IF NOT EXISTS trace_task_state AFTER UPDATE OF state ON tasks
          WHEN OLD.state<>NEW.state BEGIN
          INSERT INTO task_trace SELECT NEW.id,COALESCE(MAX(seq),0)+1,'state',NEW.state
            FROM task_trace WHERE task_id=NEW.id;
        END;
        CREATE TRIGGER IF NOT EXISTS trace_approval_created AFTER INSERT ON approvals BEGIN
          INSERT INTO task_trace SELECT NEW.task_id,COALESCE(MAX(seq),0)+1,'approval',NEW.state
            FROM task_trace WHERE task_id=NEW.task_id;
        END;
        CREATE TRIGGER IF NOT EXISTS trace_approval_state AFTER UPDATE OF state ON approvals
          WHEN OLD.state<>NEW.state BEGIN
          INSERT INTO task_trace SELECT NEW.task_id,COALESCE(MAX(seq),0)+1,'approval',NEW.state
            FROM task_trace WHERE task_id=NEW.task_id;
        END;
        INSERT INTO task_trace SELECT id,1,'snapshot',state FROM tasks
          WHERE NOT EXISTS(SELECT 1 FROM task_trace WHERE task_id=tasks.id);
      `);
      db.exec(`PRAGMA application_id=${applicationId};`);
    }
    if(current<2)db.exec(`
      CREATE TABLE IF NOT EXISTS mock_artifacts(
        id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id),request_id TEXT NOT NULL,
        name TEXT NOT NULL,text TEXT NOT NULL,bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND 16384),
        fingerprint TEXT NOT NULL,UNIQUE(task_id,request_id)
      ) WITHOUT ROWID;
      PRAGMA user_version=5;
    `);
    if(current<3)db.exec(`
      CREATE TABLE IF NOT EXISTS mock_steering(
        id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id),request_id TEXT NOT NULL,
        instruction TEXT NOT NULL,fingerprint TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN
        ('pending','sending','acknowledged','cancelled','review')),sent_at INTEGER,
        UNIQUE(task_id,request_id)
      );
      PRAGMA user_version=5;
    `);
    if(current<4)db.exec(`
      CREATE TABLE IF NOT EXISTS mock_child_inputs(
        child_id TEXT NOT NULL REFERENCES task_children(task_id),
        artifact_id TEXT NOT NULL REFERENCES mock_artifacts(id),
        PRIMARY KEY(child_id,artifact_id)
      ) WITHOUT ROWID;
      PRAGMA user_version=5;
    `);
    if(current<5){
      const columns=db.prepare('PRAGMA table_info(deliveries)').all();
      if(!columns.some(column=>column.name==='first_attempt_at'))db.exec('ALTER TABLE deliveries ADD COLUMN first_attempt_at INTEGER');
      db.exec('PRAGMA user_version=5;');
    }
    if(current<6)db.exec(mockScheduleMigration+'PRAGMA user_version=6;');
    if(current<7)db.exec(mockFragmentsMigration+'PRAGMA user_version=7;');
    if(current<8)db.exec(`
      CREATE TABLE IF NOT EXISTS mock_agent_status(
        task_id TEXT PRIMARY KEY REFERENCES tasks(id),external_id TEXT NOT NULL,seq INTEGER NOT NULL,state TEXT NOT NULL
          CHECK(state IN ('running','succeeded','failed','cancelled'))
      ) WITHOUT ROWID;
      PRAGMA user_version=8;
    `);
    if(current<9)db.exec(`
      CREATE TABLE IF NOT EXISTS mock_execution_timings(
        task_id TEXT PRIMARY KEY REFERENCES tasks(id),started_at INTEGER NOT NULL CHECK(started_at>=0),
        settled_at INTEGER CHECK(settled_at>=started_at)
      ) WITHOUT ROWID;
      PRAGMA user_version=9;
    `);
    if(current<10){
      if(!db.prepare('PRAGMA table_info(mock_steering)').all().some(column=>column.name==='origin'))
        db.exec("ALTER TABLE mock_steering ADD COLUMN origin TEXT NOT NULL DEFAULT 'legacy' CHECK(origin IN ('legacy','operator','delegated'))");
      db.exec('PRAGMA user_version=10;');
    }
    if(current<11)db.exec(`
      CREATE TABLE IF NOT EXISTS mock_web_agent_declarations(
        tenant TEXT NOT NULL, actor TEXT NOT NULL, name TEXT NOT NULL, declaration TEXT NOT NULL,
        PRIMARY KEY(tenant,actor,name)
      ) WITHOUT ROWID;
      PRAGMA user_version=11;`);
    if(current<12)db.exec(`
      CREATE TABLE IF NOT EXISTS mock_workbook_notes(
        task_id TEXT NOT NULL REFERENCES tasks(id), request_id TEXT NOT NULL, workbook_digest TEXT NOT NULL,
        cell TEXT NOT NULL, note TEXT NOT NULL, PRIMARY KEY(task_id,request_id)
      ) WITHOUT ROWID;
      PRAGMA user_version=13;`);
    if(current<13)db.exec(`
      CREATE TABLE IF NOT EXISTS mock_steering_reviews(
        steering_id TEXT PRIMARY KEY REFERENCES mock_steering(id),task_id TEXT NOT NULL REFERENCES tasks(id),
        request_id TEXT NOT NULL,review_digest TEXT NOT NULL, UNIQUE(task_id,request_id)
      ) WITHOUT ROWID;
      PRAGMA user_version=13;`);
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
}
