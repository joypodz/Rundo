import {ChildLeaseMs,ChildLifetimeMs,childLeaseAtStart,childLeaseAfterRenewal} from '@rundo/core';
import { DatabaseSync } from 'node:sqlite';
import {openLedgerSchema} from './schema.ts';
import {mockGitHubSource,requireMockGitHub,requireMockGitHubApproval,requireMockGitHubStop} from './mock-github.ts';
import {recoveryWatchdog} from './execution-port.ts';
import {MockFragmentRows} from './mock-fragments.ts';
import {MockScheduleRows} from './mock-schedule.ts';
import {MockRiskReviews} from './mock-risk-reviews.ts';
import {MockDiffReviews} from './mock-diff-review.ts';
import {allMockWebSteps,mockWebStepBit,mockWebStepIds,MockWebPlans,type MockWebPlanStepId} from './mock-web-plans.ts';
import { createHash,randomUUID } from 'node:crypto';
import {WebMockAgentDeclaration} from '@rundo/protocol';
import type { DeliveryClaim,DeliverySettlement,Outbox } from "@rundo/channels";
import {WebChannelSource,MockChannelSource,MockFragmentPrefix,MockScheduleInstallation,MockScheduleRequest,MockWebDirectPrefix,MockWebProjectPrefix,type MockWebProjectTask,MockWebReferencedPrefix,type MockWebReferencedTask,MockWebPlanPrefix,type MockWebPlanCreate,type MockWebPlanEdit,type MockWebPlanConfirm,type PreviewReceiptScope} from '@rundo/protocol';
import type { ExternalScope,ApprovalDecision,Inbound,MockArtifact,MockChildRequest,MockTransportEvent,Principal,RemoteStatus,RunState } from '@rundo/protocol';

export class Conflict extends Error {}
export interface Approval {
  id:string; action:'start'; actionDigest:string; expiresAt:number;
  state:'pending'|'approved'|'rejected'|'expired'|'withdrawn';
}
export interface Task {
  id:string; tenant:string; actor:string; channel:Inbound['channel']; installation:string; thread:string;
  text:string; driverId:string; state:RunState; externalId:string|null; cancelPending:number; summary:string|null; approval?:Approval; mode?:'direct'; projectId?:string; agentPreference?:string; childDepthLimit?:1; childDepthBlocked?:true; mockActionBudget?:{limit:number;used:number}; mockWatchdogStopRequested?:true; recovery?:{pausedUntil:number};
}
type TreeNode={id:string;parentId:string|null;depth:number;state:string;approvalState:string|null;mockObservedMs?:number};
const defaultMockActionLimit=30;
const columns='id,tenant,actor,channel,installation,thread,text,driver_id AS driverId,state,external_id AS externalId,cancel_pending AS cancelPending,summary';

export class Ledger implements Outbox {
  private readonly db:DatabaseSync;
  private readonly now:()=>number;
  private readonly schedules:MockScheduleRows;
  private readonly fragments:MockFragmentRows;
  private readonly riskReviews:MockRiskReviews;
  private readonly diffReviews:MockDiffReviews;
  private readonly webPlans:MockWebPlans;
  constructor(path:string,now=Date.now){
    this.now=now;
    this.db=new DatabaseSync(path);
    try{openLedgerSchema(this.db,this.now(),ChildLeaseMs,ChildLifetimeMs);}
    catch(error){this.db.close();throw error;}
    this.schedules=new MockScheduleRows(this.db,this.now);
    this.fragments=new MockFragmentRows(this.db,this.now);
    this.riskReviews=new MockRiskReviews(this.db,this.now);
    this.diffReviews=new MockDiffReviews(this.db,this.now);
    this.webPlans=new MockWebPlans(this.db);
    this.db.exec(`CREATE TABLE IF NOT EXISTS mock_report_annotations (
      id TEXT NOT NULL UNIQUE,artifact_id TEXT NOT NULL REFERENCES mock_artifacts(id),request_id TEXT NOT NULL,
      fingerprint TEXT NOT NULL,start INTEGER NOT NULL,end INTEGER NOT NULL,quote TEXT NOT NULL,note TEXT NOT NULL,
      PRIMARY KEY(artifact_id,request_id)
    ) WITHOUT ROWID`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS mock_web_watchdog_settings (
      tenant TEXT NOT NULL,actor TEXT NOT NULL,enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
      revision INTEGER NOT NULL,PRIMARY KEY(tenant,actor)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS mock_web_watchdog_roots (
      root_id TEXT PRIMARY KEY REFERENCES tasks(id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS mock_web_watchdog_stops (
      task_id TEXT PRIMARY KEY REFERENCES tasks(id)
    ) WITHOUT ROWID`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS mock_web_action_settings (
      tenant TEXT NOT NULL,actor TEXT NOT NULL,action_limit INTEGER NOT NULL CHECK(action_limit BETWEEN 1 AND 30),
      revision INTEGER NOT NULL,PRIMARY KEY(tenant,actor)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS mock_web_action_budgets (
      root_id TEXT PRIMARY KEY REFERENCES tasks(id),action_limit INTEGER NOT NULL CHECK(action_limit BETWEEN 1 AND 30),
      used INTEGER NOT NULL CHECK(used>=0 AND used<=action_limit)
    ) WITHOUT ROWID`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS mock_web_step_settings (
      tenant TEXT NOT NULL,actor TEXT NOT NULL,step_mask INTEGER NOT NULL CHECK(step_mask BETWEEN 1 AND 7),
      revision INTEGER NOT NULL,PRIMARY KEY(tenant,actor)
    ) WITHOUT ROWID`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS mock_web_depth_settings (
      tenant TEXT NOT NULL,actor TEXT NOT NULL,depth INTEGER NOT NULL CHECK(depth IN (1,2)),
      revision INTEGER NOT NULL,PRIMARY KEY(tenant,actor)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS mock_web_depth_limits (
      root_id TEXT PRIMARY KEY REFERENCES tasks(id),depth INTEGER NOT NULL CHECK(depth=1)
    ) WITHOUT ROWID`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS mock_web_composer_defaults (
      tenant TEXT NOT NULL,actor TEXT NOT NULL,mode TEXT NOT NULL CHECK(mode IN ('manual','direct','plan')),
      revision INTEGER NOT NULL,PRIMARY KEY(tenant,actor)
    ) WITHOUT ROWID`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS mock_web_approval_settings (
      tenant TEXT NOT NULL,actor TEXT NOT NULL,mode TEXT NOT NULL CHECK(mode IN ('inherit','strict')),
      revision INTEGER NOT NULL, PRIMARY KEY(tenant,actor)
    ) WITHOUT ROWID`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS mock_web_projects(task_id TEXT PRIMARY KEY REFERENCES tasks(id),project_id TEXT NOT NULL) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS mock_web_projects_id ON mock_web_projects(project_id,task_id);
      CREATE TABLE IF NOT EXISTS mock_web_project_context (
        task_id TEXT NOT NULL REFERENCES mock_web_projects(task_id),artifact_id TEXT NOT NULL REFERENCES mock_artifacts(id),
        PRIMARY KEY(task_id,artifact_id)
      ) WITHOUT ROWID`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS mock_web_agent_preferences(task_id TEXT PRIMARY KEY REFERENCES tasks(id),agent TEXT NOT NULL) WITHOUT ROWID`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS mock_direct_tasks(task_id TEXT PRIMARY KEY REFERENCES tasks(id)) WITHOUT ROWID`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS mock_channel_controls(
      tenant TEXT NOT NULL,channel TEXT NOT NULL,installation TEXT NOT NULL,message_id TEXT NOT NULL,
      actor TEXT NOT NULL,thread TEXT NOT NULL,task_id TEXT NOT NULL REFERENCES tasks(id),
      PRIMARY KEY(tenant,channel,installation,message_id)
    ) WITHOUT ROWID;`);
    this.db.exec('CREATE INDEX IF NOT EXISTS mock_channel_controls_task ON mock_channel_controls(task_id)');
    this.db.exec(`CREATE TABLE IF NOT EXISTS mock_github_deliveries(
      tenant TEXT NOT NULL,delivery TEXT NOT NULL,actor TEXT NOT NULL,thread TEXT NOT NULL,comment_id TEXT NOT NULL,
      task_id TEXT NOT NULL REFERENCES tasks(id),PRIMARY KEY(tenant,delivery)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS mock_github_delivery_task ON mock_github_deliveries(task_id);
    CREATE INDEX IF NOT EXISTS mock_github_delivery_comment ON mock_github_deliveries(tenant,comment_id);`);
  }
  close(){this.db.close();}
  // Hold the writer lock over dedupe and state changes so concurrent intake cannot both win.
  private tx<T>(op:()=>T){
    this.db.exec('BEGIN IMMEDIATE');
    try{const result=op();this.db.exec('COMMIT');return result;}
    catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  private webProject(who:Principal,id:string){
    return this.db.prepare(`SELECT p.project_id AS id FROM mock_web_projects p JOIN tasks t ON t.id=p.task_id
      WHERE p.task_id=? AND t.tenant=? AND t.actor=?`).get(id,who.tenant,who.actor)?.id as string|undefined;
  }
  isDirectTask(who:Principal,id:string){
    return Boolean(this.db.prepare(`SELECT 1 FROM mock_direct_tasks d JOIN tasks t ON t.id=d.task_id
      WHERE d.task_id=? AND t.tenant=? AND t.actor=?`).get(id,who.tenant,who.actor));
  }
  get(who:Principal,id:string){
    const task=this.db.prepare(`SELECT ${columns} FROM tasks WHERE id=? AND tenant=? AND actor=?`)
      .get(id,who.tenant,who.actor) as unknown as Task|undefined;
    if(!task)return undefined;
    const approval=this.db.prepare("SELECT id,'start' AS action, action_digest AS actionDigest,expires_at AS expiresAt,state FROM approvals WHERE task_id=?")
      .get(id) as unknown as Approval|undefined;
    const recovery=this.db.prepare('SELECT next_at AS pausedUntil FROM recovery_delays WHERE task_id=? AND failures>=?')
      .get(id,recoveryWatchdog.failures) as {pausedUntil:number}|undefined;
    const projectId=this.webProject(who,id),agentPreference=this.db.prepare('SELECT agent FROM mock_web_agent_preferences WHERE task_id=?').get(id)?.agent as string|undefined;
    const tree=this.db.prepare(`SELECT lim.depth AS limit_depth,COALESCE(c.depth,0) AS position
      FROM tasks t LEFT JOIN task_children c ON c.task_id=t.id
      JOIN mock_web_depth_limits lim ON lim.root_id=COALESCE(c.root_id,t.id)
      WHERE t.id=? AND t.tenant=? AND t.actor=?`).get(id,who.tenant,who.actor);
    const budget=this.db.prepare(`SELECT b.action_limit AS limit_value,b.used FROM tasks t
      LEFT JOIN task_children c ON c.task_id=t.id
      JOIN mock_web_action_budgets b ON b.root_id=COALESCE(c.root_id,t.id)
      WHERE t.id=? AND t.tenant=? AND t.actor=?`).get(id,who.tenant,who.actor);
    return {...task,...(this.db.prepare('SELECT 1 FROM mock_web_watchdog_stops WHERE task_id=?').get(id)&&{mockWatchdogStopRequested:true as const}),...(budget&&{mockActionBudget:{limit:Number(budget.limit_value),used:Number(budget.used)}}),...(tree&&{childDepthLimit:1 as const,...(tree.position===1&&{childDepthBlocked:true as const})}),...(agentPreference&&{agentPreference}),...(projectId&&{projectId}),...(this.isDirectTask(who,id)&&{mode:'direct' as const}),...(approval&&{approval}),...(recovery&&{recovery:{pausedUntil:recovery.pausedUntil}})};
  }
  approvedMockDiff(who:Principal,taskId:string,artifactId:string,reviewId:string,digest:string){
    if(!this.diffReviews.approved(who,taskId,artifactId,reviewId,digest))return undefined;
    return this.readMockArtifact(who,artifactId);
  }
  requestMockDiffReview(who:Principal,taskId:string,artifactId:string){
    return this.diffReviews.request(who,taskId,artifactId);
  }
  decideMockDiffReview(who:Principal,taskId:string,artifactId:string,reviewId:string,digest:string,decision:'approved'|'rejected'){
    return this.diffReviews.decide(who,taskId,artifactId,reviewId,digest,decision);
  }
  listMockRiskReviews(who:Principal,taskId:string){return this.riskReviews.list(who,taskId);}
  openMockRiskReview(who:Principal,taskId:string,requestId:string,action:unknown){
    return this.riskReviews.open(who,taskId,requestId,action);
  }
  decideMockRiskReview(who:Principal,taskId:string,id:string,digest:string,decision:'acknowledged'|'rejected'){
    return this.riskReviews.decide(who,taskId,id,digest,decision);
  }
  webMockWatchdogSetting(who:Principal){
    const row=this.db.prepare('SELECT enabled,revision FROM mock_web_watchdog_settings WHERE tenant=? AND actor=?')
      .get(who.tenant,who.actor);
    return {enabled:row?.enabled===1,revision:Number(row?.revision??0)};
  }
  setWebMockWatchdogSetting(who:Principal,enabled:boolean,expected:number){
    return this.tx(()=>{
      const current=this.webMockWatchdogSetting(who);
      if(current.revision!==expected)throw new Conflict('连续错误保护设置已变更，请重新读取');
      if(enabled===current.enabled)return current;
      this.db.prepare(`INSERT INTO mock_web_watchdog_settings VALUES(?,?,?,?)
        ON CONFLICT(tenant,actor) DO UPDATE SET enabled=excluded.enabled,revision=excluded.revision`)
        .run(who.tenant,who.actor,Number(enabled),current.revision+1);
      return this.webMockWatchdogSetting(who);
    });
  }
  webMockActionSetting(who:Principal){
    const row=this.db.prepare('SELECT action_limit AS limit_value,revision FROM mock_web_action_settings WHERE tenant=? AND actor=?')
      .get(who.tenant,who.actor);
    return {limit:Number(row?.limit_value??defaultMockActionLimit),revision:Number(row?.revision??0)};
  }
  setWebMockActionSetting(who:Principal,limit:number,expected:number){
    return this.tx(()=>{
      const current=this.webMockActionSetting(who);
      if(current.revision!==expected)throw new Conflict('Mock 动作配额已变更，请先重新读取');
      if(limit===current.limit)return current;
      this.db.prepare(`INSERT INTO mock_web_action_settings VALUES(?,?,?,?)
        ON CONFLICT(tenant,actor) DO UPDATE SET action_limit=excluded.action_limit,revision=excluded.revision`)
        .run(who.tenant,who.actor,limit,current.revision+1);
      return this.webMockActionSetting(who);
    });
  }
  private chargeWebMockAction(taskId:string){
    const root=this.db.prepare('SELECT root_id FROM task_children WHERE task_id=?').get(taskId)?.root_id??taskId;
    if(this.db.prepare('UPDATE mock_web_action_budgets SET used=used+1 WHERE root_id=? AND used<action_limit').run(root).changes===1)return;
    if(this.db.prepare('SELECT 1 FROM mock_web_action_budgets WHERE root_id=?').get(root))
      throw new Conflict('此 Mock 任务树已达到动作配额');
  }
  private webMockStepMask(who:Principal){
    const row=this.db.prepare('SELECT step_mask AS mask,revision FROM mock_web_step_settings WHERE tenant=? AND actor=?')
      .get(who.tenant,who.actor);
    return {mask:Number(row?.mask??allMockWebSteps),revision:Number(row?.revision??0)};
  }
  webMockStepSetting(who:Principal){
    const {mask,revision}=this.webMockStepMask(who);
    return {allowed:mockWebStepIds.filter(id=>Boolean(mockWebStepBit(id)&mask)),revision};
  }
  setWebMockStepSetting(who:Principal,allowed:readonly MockWebPlanStepId[],expected:number){
    return this.tx(()=>{
      const current=this.webMockStepMask(who),mask=allowed.reduce((bits,id)=>bits|mockWebStepBit(id),0);
      if(current.revision!==expected)throw new Conflict('模板设置已变更，请先重新读取');
      if(mask===current.mask)return this.webMockStepSetting(who);
      this.db.prepare(`INSERT INTO mock_web_step_settings VALUES(?,?,?,?)
        ON CONFLICT(tenant,actor) DO UPDATE SET step_mask=excluded.step_mask,revision=excluded.revision`)
        .run(who.tenant,who.actor,mask,current.revision+1);
      return this.webMockStepSetting(who);
    });
  }
  webDepthSetting(who:Principal){
    const row=this.db.prepare('SELECT depth,revision FROM mock_web_depth_settings WHERE tenant=? AND actor=?')
      .get(who.tenant,who.actor);
    return {depth:row?.depth===1?1 as const:2 as const,revision:Number(row?.revision??0)};
  }
  setWebDepthSetting(who:Principal,depth:1|2,expected:number){
    return this.tx(()=>{
      const current=this.webDepthSetting(who);
      if(current.revision!==expected)throw new Conflict('嵌套限制已变更，请先重新读取');
      if(current.depth===depth)return current;
      this.db.prepare(`INSERT INTO mock_web_depth_settings VALUES(?,?,?,?)
        ON CONFLICT(tenant,actor) DO UPDATE SET depth=excluded.depth,revision=excluded.revision`)
        .run(who.tenant,who.actor,depth,current.revision+1);
      return this.webDepthSetting(who);
    });
  }
  webComposerDefault(who:Principal){
    const row=this.db.prepare('SELECT mode,revision FROM mock_web_composer_defaults WHERE tenant=? AND actor=?')
      .get(who.tenant,who.actor);
    const mode=row?.mode==='direct'?'direct' as const:row?.mode==='plan'?'plan' as const:'manual' as const;
    return {mode,revision:Number(row?.revision??0)};
  }
  setWebComposerDefault(who:Principal,mode:'manual'|'direct'|'plan',expected:number){
    return this.tx(()=>{
      const current=this.webComposerDefault(who);
      if(current.revision!==expected)throw new Conflict('默认方式已变更，请先重新读取');
      if(current.mode===mode)return current;
      this.db.prepare(`INSERT INTO mock_web_composer_defaults VALUES(?,?,?,?)
        ON CONFLICT(tenant,actor) DO UPDATE SET mode=excluded.mode,revision=excluded.revision`)
        .run(who.tenant,who.actor,mode,current.revision+1);
      return this.webComposerDefault(who);
    });
  }
  webApprovalSetting(who:Principal){
    const row=this.db.prepare('SELECT mode,revision FROM mock_web_approval_settings WHERE tenant=? AND actor=?')
      .get(who.tenant,who.actor);
    return {mode:row?.mode==='strict'?'strict' as const:'inherit' as const,revision:Number(row?.revision??0)};
  }
  setWebApprovalSetting(who:Principal,mode:'inherit'|'strict',expected:number){
    return this.tx(()=>{
      const current=this.webApprovalSetting(who);
      if(current.revision!==expected)throw new Conflict('审批设置已变更，请先重新读取');
      if(current.mode===mode)return current;
      this.db.prepare(`INSERT INTO mock_web_approval_settings VALUES(?,?,?,?)
        ON CONFLICT(tenant,actor) DO UPDATE SET mode=excluded.mode,revision=excluded.revision`)
        .run(who.tenant,who.actor,mode,current.revision+1);
      return this.webApprovalSetting(who);
    });
  }
  createWebPlan(who:Principal,input:MockWebPlanCreate){return this.tx(()=>this.webPlans.create(who,input,this.webMockStepMask(who).mask));}
  pendingWebPlans(who:Principal){return this.webPlans.pending(who);}
  readWebPlan(who:Principal,id:string){return this.webPlans.read(who,id);}
  editWebPlan(who:Principal,id:string,input:MockWebPlanEdit){return this.tx(()=>this.webPlans.edit(who,id,input));}
  confirmWebPlan(who:Principal,id:string,input:MockWebPlanConfirm,approvalPolicy?:(who:Principal,event:Inbound)=>number|undefined){
    // A confirmed plan first admits one parent; its workers wait until this parent really starts.
    return this.tx(()=>this.webPlans.confirm(who,id,input,(prompt,workers)=>{
      if(workers>this.webMockActionSetting(who).limit)throw new Conflict('已选 Worker 超过新任务的 Mock 动作配额');
      const event={...WebChannelSource,messageId:MockWebPlanPrefix+id+':root',text:'Mock plan root: '+prompt};
      const ttl=approvalPolicy?.(who,event);
      if(ttl!==undefined&&(!Number.isSafeInteger(ttl)||ttl<=0||ttl>86_400_000))throw Error('审批期限配置无效');
      return this.receiveInTransaction(who,event,'preview-mock',ttl,false).task.id;
    }));
  }
  webInbox(who:Principal){
    const {channel,installation,thread}=WebChannelSource;
    return this.db.prepare(`WITH scoped AS (
        SELECT t.id,t.state,a.state AS approval,CASE WHEN c.task_id IS NULL THEN 0 ELSE 1 END AS child,
          CASE WHEN t.state IN ('submitting','running','cancel_requested') AND d.failures>=${recoveryWatchdog.failures} THEN 1 ELSE 0 END AS recovering,CASE
          WHEN t.state='queued' AND a.state='pending' THEN 0
          WHEN t.state IN ('submitting','running','cancel_requested') AND d.failures>=${recoveryWatchdog.failures} THEN 0
          WHEN t.state IN ('queued','submitting','running','cancel_requested') THEN 1
          ELSE 2 END AS priority
        FROM tasks t LEFT JOIN approvals a ON a.task_id=t.id
        LEFT JOIN task_children c ON c.task_id=t.id LEFT JOIN recovery_delays d ON d.task_id=t.id
        WHERE t.tenant=? AND t.actor=? AND t.channel=? AND t.installation=? AND t.thread=?
          AND (c.task_id IS NULL OR (((t.state='queued' AND a.state='pending') OR
            (t.state IN ('submitting','running','cancel_requested') AND d.failures>=${recoveryWatchdog.failures})) AND EXISTS(
            SELECT 1 FROM tasks root WHERE root.id=c.root_id AND root.tenant=t.tenant AND root.actor=t.actor
              AND root.channel=t.channel AND root.installation=t.installation AND root.thread=t.thread
          )))
      ), ranked AS (
        SELECT *,ROW_NUMBER() OVER(PARTITION BY priority ORDER BY recovering,id) AS position FROM scoped
      )
      SELECT id,state,approval,priority,child,recovering FROM ranked WHERE position<=11 ORDER BY priority,recovering,id`).all(who.tenant,who.actor,channel,installation,thread);
  }
  webProjectArtifacts(who:Principal,projectId:string){
    return this.db.prepare(`SELECT 'artifact://'||a.id AS ref,a.name,a.bytes FROM mock_artifacts a
      JOIN tasks t ON t.id=a.task_id JOIN mock_web_projects p ON p.task_id=t.id
      WHERE t.tenant=? AND t.actor=? AND p.project_id=? ORDER BY a.id LIMIT 20`)
      .all(who.tenant,who.actor,projectId);
  }
  webProjectContext(who:Principal,id:string){
    if(!this.webProject(who,id))return undefined;
    return this.db.prepare(`SELECT 'artifact://'||a.id AS ref,a.name,a.bytes FROM mock_web_project_context c
      JOIN mock_artifacts a ON a.id=c.artifact_id WHERE c.task_id=? ORDER BY a.id`).all(id);
  }
  webProjectTasks(who:Principal,projectId:string,after:string){
    const {channel,installation,thread}=WebChannelSource;
    return this.db.prepare(`SELECT t.id,t.state,a.state AS approval FROM mock_web_projects p
      JOIN tasks t ON t.id=p.task_id LEFT JOIN approvals a ON a.task_id=t.id
      WHERE t.tenant=? AND t.actor=? AND t.channel=? AND t.installation=? AND t.thread=?
        AND p.project_id=? AND t.id>? ORDER BY t.id LIMIT 31`)
      .all(who.tenant,who.actor,channel,installation,thread,projectId,after);
  }
  webTasks(who:Principal,after:string,filter="all"){
    const {channel,installation,thread}=WebChannelSource;
    return this.db.prepare(`SELECT t.id,t.state,a.state AS approval FROM tasks t
      LEFT JOIN approvals a ON a.task_id=t.id
      WHERE t.tenant=? AND t.actor=? AND t.channel=? AND t.installation=? AND t.thread=?
        AND t.id>? AND NOT EXISTS(SELECT 1 FROM task_children c WHERE c.task_id=t.id)
        AND CASE ?
          WHEN 'all' THEN 1
          WHEN 'approval' THEN t.state='queued' AND a.state='pending'
          WHEN 'active' THEN t.state IN ('queued','submitting','running','cancel_requested')
          WHEN 'finished' THEN t.state IN ('succeeded','failed','cancelled')
          ELSE 0 END
      ORDER BY t.id LIMIT 31`).all(who.tenant,who.actor,channel,installation,thread,after,filter);
  }
  trace(who:Principal,id:string,after:number){
    // Scope the lookup and page together; a missing or other owner's task is indistinguishable.
    return this.db.prepare(`SELECT e.seq,e.kind,e.state FROM task_trace e
      JOIN tasks t ON t.id=e.task_id
      WHERE e.task_id=? AND t.tenant=? AND t.actor=? AND e.seq>?
      ORDER BY e.seq LIMIT 51`).all(id,who.tenant,who.actor,after) as unknown as Array<{
        seq:number; kind:'snapshot'|'state'|'approval'; state:string;
      }>;
  }
  mockTaskProvenance(who:Principal,id:string){
    const row=this.db.prepare(`SELECT t.channel,
      CASE WHEN x.task_id IS NOT NULL THEN 'signed-fixture'
           WHEN c.task_id IS NOT NULL THEN 'child'
           WHEN t.installation=? THEN 'schedule'
           WHEN EXISTS(SELECT 1 FROM mock_web_plan_roots r JOIN mock_web_plans p ON p.id=r.plan_id
             WHERE r.root_task_id=t.id AND p.tenant=t.tenant AND p.actor=t.actor AND p.confirmation IS NOT NULL)
             THEN 'confirmed-plan' ELSE 'internal' END AS admission,
      a.state AS approval,t.state,(t.external_id IS NOT NULL) AS originalAttached,
      EXISTS(SELECT 1 FROM task_trace e WHERE e.task_id=t.id AND e.kind IN ('state','snapshot') AND e.state=t.state
        AND e.state IN ('succeeded','failed','cancelled')) AS terminalRecorded
      FROM tasks t LEFT JOIN approvals a ON a.task_id=t.id
      LEFT JOIN task_children c ON c.task_id=t.id LEFT JOIN external_sources x ON x.task_id=t.id
      WHERE t.id=? AND t.tenant=? AND t.actor=? AND t.driver_id='preview-mock'
        AND (t.channel IN ('web','cli','vscode') OR x.task_id IS NOT NULL)
    `).get(MockScheduleInstallation,id,who.tenant,who.actor);
    return row?{...row,originalAttached:row.originalAttached===1,terminalRecorded:row.terminalRecorded===1}:undefined;
  }
  mockChildLogTrace(who:Principal,id:string,after:number){
    const rows=this.db.prepare(`SELECT e.seq,e.kind,e.state FROM tasks t
      JOIN task_children c ON c.task_id=t.id
      JOIN tasks p ON p.id=c.parent_id AND p.tenant=t.tenant AND p.actor=t.actor
      LEFT JOIN task_trace e ON e.task_id=t.id AND e.seq>?
      WHERE t.id=? AND t.tenant=? AND t.actor=? AND t.driver_id='preview-mock'
        AND t.external_id IS NOT NULL AND t.channel IN ('web','cli','vscode') AND t.installation<>?
        AND NOT EXISTS(SELECT 1 FROM external_sources x WHERE x.task_id=t.id)
      ORDER BY e.seq LIMIT 21`).all(after,id,who.tenant,who.actor,MockScheduleInstallation) as unknown as
        Array<{seq:number;kind:string;state:string}>;
    if(!rows.length)return undefined;
    return rows.filter(row=>row.seq!==null);
  }
  mockCoreTreeSnapshot(who:Principal,rootId:string){
    // Deferred read transaction pins one view across the bounded tree and traces.
    // The source ledger never receives writes from the compatibility workflow.
    this.db.exec('BEGIN');
    try{
      if(!this.mayAnnotateMockWorkbook(who,rootId)||
        this.db.prepare('SELECT 1 FROM task_children WHERE task_id=?').get(rootId))return undefined;
      const rows=this.taskTree(who,rootId);
      if(!rows.length||rows.some(row=>!this.mayAnnotateMockWorkbook(who,row.id)))return undefined;
      return rows.map(row=>({id:row.id,parentId:row.parentId,depth:row.depth,state:row.state,
        approval:row.approvalState,events:this.trace(who,row.id,0).map(({seq,kind,state})=>({seq,kind,state}))}));
    }finally{this.db.exec('ROLLBACK');}
  }
  writeMockArtifact(who:Principal,taskId:string,input:MockArtifact){
    return this.tx(()=>{
      if(!this.ownsTask(who,taskId)||this.db.prepare('SELECT 1 FROM external_sources WHERE task_id=?').get(taskId))return undefined;
      const fingerprint=createHash('sha256').update(JSON.stringify([input.name,input.text])).digest('hex');
      const previous=this.db.prepare('SELECT id,fingerprint FROM mock_artifacts WHERE task_id=? AND request_id=?')
        .get(taskId,input.requestId);
      if(previous){
        if(previous.fingerprint!==fingerprint)throw new Conflict('产物请求标识已被用于其他内容');
        return {ref:'artifact://'+previous.id,duplicate:true};
      }
      const count=this.db.prepare('SELECT count(*) AS count FROM mock_artifacts WHERE task_id=?').get(taskId);
      if(Number(count?.count)>=8)throw new Conflict('任务的本地产物数已达上限');
      const id=randomUUID();
      this.db.prepare('INSERT INTO mock_artifacts VALUES(?,?,?,?,?,?,?)')
        .run(id,taskId,input.requestId,input.name,input.text,Buffer.byteLength(input.text),fingerprint);
      return {ref:'artifact://'+id,duplicate:false};
    });
  }
  mockArtifacts(who:Principal,taskId:string){
    if(!this.ownsTask(who,taskId))return undefined;
    return this.db.prepare(`SELECT 'artifact://'||x.id AS ref,x.name,x.bytes FROM mock_artifacts x JOIN tasks t ON t.id=x.task_id
      WHERE x.task_id=? AND t.tenant=? AND t.actor=? ORDER BY x.id`).all(taskId,who.tenant,who.actor);
  }
  readMockArtifact(who:Principal,id:string){
    return this.db.prepare(`SELECT x.name,x.text FROM mock_artifacts x JOIN tasks t ON t.id=x.task_id
      WHERE x.id=? AND t.tenant=? AND t.actor=?`).get(id,who.tenant,who.actor) as {name:string;text:string}|undefined;
  }
  mockReportForAnnotation(who:Principal,taskId:string,artifactId:string){
    return this.db.prepare(`SELECT a.name,a.text FROM mock_artifacts a JOIN tasks t ON t.id=a.task_id
      WHERE a.id=? AND t.id=? AND t.tenant=? AND t.actor=? AND (a.name GLOB '*.txt' OR a.name GLOB '*.md' OR a.name GLOB '*.csv')`)
      .get(artifactId,taskId,who.tenant,who.actor) as {name:string;text:string}|undefined;
  }
  mayAnnotateMockWorkbook(who:Principal,taskId:string){
    return Boolean(this.db.prepare(`SELECT 1 FROM tasks t
      WHERE t.id=? AND t.tenant=? AND t.actor=? AND t.driver_id='preview-mock'
        AND NOT EXISTS(SELECT 1 FROM external_sources x WHERE x.task_id=t.id)`)
      .get(taskId,who.tenant,who.actor));
  }
  mockWorkbookNotes(who:Principal,taskId:string,digest:string){
    if(!this.mayAnnotateMockWorkbook(who,taskId))return undefined;
    return this.db.prepare('SELECT cell,note FROM mock_workbook_notes WHERE task_id=? AND workbook_digest=? ORDER BY cell,request_id LIMIT 32')
      .all(taskId,digest);
  }
  writeMockWorkbookNote(who:Principal,taskId:string,digest:string,input:{requestId:string;cell:string;note:string}){
    return this.tx(()=>{
      if(!this.mayAnnotateMockWorkbook(who,taskId))return undefined;
      const previous=this.db.prepare('SELECT workbook_digest,cell,note FROM mock_workbook_notes WHERE task_id=? AND request_id=?')
        .get(taskId,input.requestId);
      if(previous){
        if(previous.workbook_digest!==digest||previous.cell!==input.cell||previous.note!==input.note)
          throw new Conflict('批注请求标识已用于其他内容');
        return {duplicate:true};
      }
      const count=this.db.prepare('SELECT count(*) AS count FROM mock_workbook_notes WHERE task_id=?').get(taskId);
      if(Number(count?.count)>=32)throw new Conflict('任务已达到本机工作簿批注上限');
      this.db.prepare('INSERT INTO mock_workbook_notes VALUES(?,?,?,?,?)')
        .run(taskId,input.requestId,digest,input.cell,input.note);
      return {duplicate:false};
    });
  }
  mockReportAnnotations(who:Principal,taskId:string,artifactId:string){
    if(!this.mockReportForAnnotation(who,taskId,artifactId))return undefined;
    return this.db.prepare('SELECT id,start,end,quote,note FROM mock_report_annotations WHERE artifact_id=? ORDER BY start,end,id').all(artifactId);
  }
  writeMockReportAnnotation(who:Principal,taskId:string,artifactId:string,input:{
    requestId:string;previewDigest:string;start:number;end:number;quote:string;note:string;
  }){
    return this.tx(()=>{
      if(!this.mockReportForAnnotation(who,taskId,artifactId))return undefined;
      const fingerprint=createHash('sha256').update(JSON.stringify([input.previewDigest,input.start,input.end,input.quote,input.note])).digest('hex');
      const previous=this.db.prepare('SELECT id,fingerprint FROM mock_report_annotations WHERE artifact_id=? AND request_id=?')
        .get(artifactId,input.requestId);
      if(previous){
        if(previous.fingerprint!==fingerprint)throw new Conflict('批注请求标识已用于其他内容');
        return {id:String(previous.id),duplicate:true};
      }
      const count=this.db.prepare('SELECT count(*) AS count FROM mock_report_annotations WHERE artifact_id=?').get(artifactId);
      if(Number(count?.count)>=16)throw new Conflict('此报告已达到本机批注上限');
      const id=randomUUID();
      this.db.prepare('INSERT INTO mock_report_annotations VALUES(?,?,?,?,?,?,?,?)')
        .run(id,artifactId,input.requestId,fingerprint,input.start,input.end,input.quote,input.note);
      return {id,duplicate:false};
    });
  }
  private mockSteerLeaseExpired(taskId:string){
    return Boolean(this.db.prepare('SELECT 1 FROM child_leases WHERE task_id=? AND expires_at<=?').get(taskId,this.now()));
  }
  enqueueMockSteer(who:Principal,taskId:string,requestId:string,instruction:string,driverId:string,origin:'operator'|'delegated'='operator'){
    return this.tx(()=>{
      const task=this.get(who,taskId);
      if(!task||task.driverId!==driverId||this.db.prepare('SELECT 1 FROM external_sources WHERE task_id=?').get(taskId))
        return undefined;
      const fingerprint=createHash('sha256').update(instruction).digest('hex');
      const prior=this.db.prepare('SELECT id,fingerprint,origin FROM mock_steering WHERE task_id=? AND request_id=?').get(taskId,requestId);
      if(prior){
        if(prior.fingerprint!==fingerprint||(prior.origin!=='legacy'&&prior.origin!==origin))throw new Conflict('转向请求标识已用于其他内容或来源');
        return {id:String(prior.id),duplicate:true};
      }
      if(task.state!=='running'||task.cancelPending||this.mockSteerLeaseExpired(taskId))
        throw new Conflict('任务没有在运行、正在停止或租约已到期');
      // Leave one of the eight steering admissions available to the operator route.
      const count=this.db.prepare("SELECT count(*) AS count,COALESCE(sum(origin<>'operator'),0) AS ordinary FROM mock_steering WHERE task_id=?").get(taskId);
      if(Number(count?.count)>=8||(origin==='delegated'&&Number(count?.ordinary)>=7))throw new Conflict('任务转向次数已达上限');
      this.chargeWebMockAction(taskId);
      const id=randomUUID();
      this.db.prepare("INSERT INTO mock_steering(id,task_id,request_id,instruction,fingerprint,state,sent_at,origin) VALUES(?,?,?,?,?,'pending',NULL,?)")
        .run(id,taskId,requestId,instruction,fingerprint,origin);
      return {id,duplicate:false};
    });
  }
  claimMockSteer(who:Principal,taskId:string){
    return this.tx(()=>{
      const task=this.get(who,taskId);
      if(task?.state!=='running'||task.cancelPending||this.mockSteerLeaseExpired(taskId))return undefined;
      const now=this.now();
      this.db.prepare(`UPDATE mock_steering SET state='review',instruction='' WHERE task_id=?
        AND state='sending' AND sent_at<=?`).run(taskId,now-10_000);
      // An ambiguous command blocks later commands; never replay it or silently overtake it.
      if(this.db.prepare("SELECT 1 FROM mock_steering WHERE task_id=? AND state IN ('sending','review') AND NOT EXISTS(SELECT 1 FROM mock_steering_reviews r WHERE r.steering_id=mock_steering.id)").get(taskId))
        return undefined;
      const next=this.db.prepare("SELECT id,instruction FROM mock_steering WHERE task_id=? AND state='pending' ORDER BY CASE WHEN origin='operator' THEN 0 ELSE 1 END,rowid LIMIT 1")
        .get(taskId) as {id:string;instruction:string}|undefined;
      if(!next)return undefined;
      this.db.prepare("UPDATE mock_steering SET state='sending',sent_at=? WHERE id=?").run(now,next.id);
      return next;
    });
  }
  settleMockSteer(who:Principal,taskId:string,id:string,state:'acknowledged'|'review'){
    this.db.prepare(`UPDATE mock_steering SET state=?,instruction='' WHERE id=? AND task_id=? AND state='sending'
      AND EXISTS(SELECT 1 FROM tasks WHERE id=? AND tenant=? AND actor=?)`).run(state,id,taskId,taskId,who.tenant,who.actor);
  }
  mockSteering(who:Principal,taskId:string){
    if(!this.ownsTask(who,taskId))return undefined;
    return this.db.prepare(`SELECT id,CASE
      WHEN EXISTS(SELECT 1 FROM mock_steering_reviews r WHERE r.steering_id=mock_steering.id) THEN 'dismissed'
      WHEN state='sending' AND sent_at<=? THEN 'review' ELSE state END AS state
      FROM mock_steering WHERE task_id=? ORDER BY rowid`).all(this.now()-10_000,taskId);
  }
  private mockSteeringReviewTask(who:Principal,id:string){
    const task=this.get(who,id);
    return task?.driverId==='preview-mock'&&task.externalId&&task.installation!==MockScheduleInstallation&&
      !this.db.prepare('SELECT 1 FROM external_sources WHERE task_id=?').get(id)?task:undefined;
  }
  private steeringReviewDigest(task:Task,row:{id:string;request_id:string;fingerprint:string}){
    return createHash('sha256').update(JSON.stringify(['mock-steer-dismiss/v1',task.id,task.externalId,
      row.id,row.request_id,row.fingerprint])).digest('hex');
  }
  mockSteeringReviewChoices(who:Principal,taskId:string){
    const task=this.mockSteeringReviewTask(who,taskId);
    if(!task||task.state!=='running'||task.cancelPending||this.mockSteerLeaseExpired(taskId)||
      this.db.prepare("SELECT 1 FROM mock_steering WHERE task_id=? AND state='sending'").get(taskId))return [];
    const rows=this.db.prepare(`SELECT id,request_id,fingerprint FROM mock_steering
      WHERE task_id=? AND state='review' AND NOT EXISTS(
        SELECT 1 FROM mock_steering_reviews r WHERE r.steering_id=mock_steering.id
      ) ORDER BY rowid LIMIT 8`).all(taskId) as {id:string;request_id:string;fingerprint:string}[];
    return rows.map(row=>({id:row.id,digest:this.steeringReviewDigest(task,row)}));
  }
  dismissMockSteeringReview(who:Principal,taskId:string,input:{id:string;requestId:string;digest:string}){
    return this.tx(()=>{
      const task=this.mockSteeringReviewTask(who,taskId);
      if(!task)return undefined;
      const row=this.db.prepare('SELECT id,request_id,fingerprint,state FROM mock_steering WHERE task_id=? AND id=?')
        .get(taskId,input.id) as {id:string;request_id:string;fingerprint:string;state:string}|undefined;
      if(!row)return undefined;
      if(this.steeringReviewDigest(task,row)!==input.digest)throw new Conflict('转向复核与原执行不匹配');
      const recorded=this.db.prepare('SELECT request_id,review_digest FROM mock_steering_reviews WHERE steering_id=?').get(row.id);
      if(recorded){
        if(recorded.request_id!==input.requestId||recorded.review_digest!==input.digest)throw new Conflict('该转向已复核');
        return {id:row.id,state:'dismissed' as const,duplicate:true};
      }
      if(row.state!=='review'||task.state!=='running'||task.cancelPending||this.mockSteerLeaseExpired(taskId)||
        this.db.prepare("SELECT 1 FROM mock_steering WHERE task_id=? AND state='sending'").get(taskId))
        throw new Conflict('转向复核不再可用；不会越过尚在发送的指令');
      if(this.db.prepare('SELECT 1 FROM mock_steering_reviews WHERE task_id=? AND request_id=?').get(taskId,input.requestId))
        throw new Conflict('复核请求标识已使用');
      this.db.prepare('INSERT INTO mock_steering_reviews VALUES(?,?,?,?)').run(row.id,taskId,input.requestId,input.digest);
      return {id:row.id,state:'dismissed' as const,duplicate:false};
    });
  }
  private cancelMockSteering(taskId:string){
    this.db.prepare(`UPDATE mock_steering SET instruction='',state=CASE WHEN state='sending' THEN 'review' ELSE 'cancelled' END
      WHERE task_id=? AND state IN ('pending','sending')`).run(taskId);
  }
  taskState(who:Principal,id:string){
    return this.db.prepare('SELECT state FROM tasks WHERE id=? AND tenant=? AND actor=?')
      .get(id,who.tenant,who.actor)?.state as RunState|undefined;
  }
  ownsTask(who:Principal,id:string){
    return Boolean(this.db.prepare('SELECT 1 FROM tasks WHERE id=? AND tenant=? AND actor=?').get(id,who.tenant,who.actor));
  }
  receive(who:Principal,event:Inbound,driverId:string,approvalTtlMs?:number,external=false){
    if(mockGitHubSource(event))throw new Conflict('GitHub 模拟安装需要专用签名接单');
    return this.tx(()=>this.receiveInTransaction(who,event,driverId,approvalTtlMs,external));
  }
  receiveMockGitHub(who:Principal,event:Inbound,delivery:string,approvalTtlMs:number){
    requireMockGitHubApproval(approvalTtlMs);
    const result=this.bindMockGitHub(who,event,delivery,()=>{
      const saved=this.receiveInTransaction(who,event,'preview-mock',approvalTtlMs,true);
      return {taskId:saved.task.id,saved};
    })!;
    return result.saved;
  }
  stopMockGitHub(who:Principal,event:Inbound,delivery:string,id:string){
    requireMockGitHubStop(event,id);
    return this.bindMockGitHub(who,event,delivery,()=>this.stopMockThreadInTransaction(who,event,id));
  }
  private bindMockGitHub<T extends {taskId:string}>(who:Principal,event:Inbound,delivery:string,perform:()=>T|undefined){
    requireMockGitHub(event,delivery);
    return this.tx(()=>{
      const source=this.db.prepare(`SELECT actor,thread,comment_id AS commentId,task_id AS taskId FROM mock_github_deliveries
        WHERE tenant=? AND delivery=?`).get(who.tenant,delivery);
      if(source&&(source.actor!==who.actor||source.thread!==event.thread||source.commentId!==event.messageId))
        throw new Conflict('GitHub 模拟投递已绑定其他评论');
      const comment=this.db.prepare(`SELECT actor,thread,task_id AS taskId FROM mock_github_deliveries WHERE tenant=? AND comment_id=? LIMIT 1`)
        .get(who.tenant,event.messageId);
      if(comment&&(comment.actor!==who.actor||comment.thread!==event.thread))
        throw new Conflict('GitHub 模拟评论已绑定其他议题或操作者');
      const result=perform();
      if(!result)return undefined;
      if((comment&&comment.taskId!==result.taskId)||(source&&source.taskId!==result.taskId))
        throw new Conflict('GitHub 模拟评论已绑定其他任务');
      if(!source){
        const count=this.db.prepare('SELECT count(*) AS n FROM mock_github_deliveries WHERE tenant=? AND comment_id=?')
          .get(who.tenant,event.messageId);
        if(Number(count?.n)>=8)throw new Conflict('GitHub 模拟投递关联达到上限');
        this.db.prepare('INSERT INTO mock_github_deliveries VALUES(?,?,?,?,?,?)')
          .run(who.tenant,delivery,who.actor,event.thread,event.messageId,result.taskId);
      }
      return result;
    });
  }
  receiveWebDirect(who:Principal,requestId:string,prompt:string,approvalPolicy?:(who:Principal,event:Inbound)=>number|undefined){
    const event={...WebChannelSource,messageId:MockWebDirectPrefix+requestId,text:prompt};
    const ttl=approvalPolicy?.(who,event);
    if(ttl!==undefined&&(!Number.isSafeInteger(ttl)||ttl<=0||ttl>86_400_000))throw Error('审批期限配置无效');
    return this.tx(()=>this.receiveInTransaction(who,event,'preview-mock',ttl,false,true));
  }
  receiveWebProject(who:Principal,input:MockWebProjectTask,approvalPolicy?:(who:Principal,event:Inbound)=>number|undefined){
    const event={...WebChannelSource,messageId:MockWebProjectPrefix+input.requestId,text:input.prompt};
    const ttl=approvalPolicy?.(who,event);
    if(ttl!==undefined&&(!Number.isSafeInteger(ttl)||ttl<=0||ttl>86_400_000))throw Error('审批期限配置无效');
    return this.tx(()=>this.bindWebProjectArtifacts(who,input.projectId,input.artifactRefs,
      this.receiveInTransaction(who,event,'preview-mock',ttl,false,false,input.projectId)));
  }
  receiveWebReferenced(who:Principal,input:MockWebReferencedTask,approvalPolicy?:(who:Principal,event:Inbound)=>number|undefined){
    const event={...WebChannelSource,messageId:MockWebReferencedPrefix+input.requestId,text:input.prompt};
    const ttl=approvalPolicy?.(who,event);
    if(ttl!==undefined&&(!Number.isSafeInteger(ttl)||ttl<=0||ttl>86_400_000))throw Error('审批期限配置无效');
    return this.tx(()=>{
      const recorded=this.receiveInTransaction(who,event,'preview-mock',ttl,false,input.mode==='direct',input.projectId,input.agent);
      return input.projectId?this.bindWebProjectArtifacts(who,input.projectId,input.artifactRefs,recorded):recorded;
    });
  }
  private bindWebProjectArtifacts(who:Principal,projectId:string,artifactRefs:readonly string[]|undefined,result:{task:Task;duplicate:boolean}){
    const refs=(artifactRefs??[]).map(ref=>ref.slice(11)).sort();
    if(result.duplicate){
      const prior=this.db.prepare('SELECT artifact_id FROM mock_web_project_context WHERE task_id=? ORDER BY artifact_id')
        .all(result.task.id).map(row=>String(row.artifact_id));
      if(JSON.stringify(prior)!==JSON.stringify(refs))throw new Conflict('任务请求已绑定其他产物引用');
      return result;
    }
    for(const ref of refs){
      const allowed=this.db.prepare(`SELECT 1 FROM mock_artifacts a JOIN tasks t ON t.id=a.task_id
        JOIN mock_web_projects p ON p.task_id=t.id
        WHERE a.id=? AND t.tenant=? AND t.actor=? AND p.project_id=?`).get(ref,who.tenant,who.actor,projectId);
      if(!allowed)throw new Conflict('产物不在当前项目的授权范围内');
      this.db.prepare('INSERT INTO mock_web_project_context VALUES(?,?)').run(result.task.id,ref);
    }
    return result;
  }
  private receiveInTransaction(who:Principal,event:Inbound,driverId:string,approvalTtlMs:number|undefined,external:boolean,direct=false,projectId?:string,agentPreference?:string){
    const {channel,installation,thread,messageId,text}=event;
    if(external&&this.priorMockControl(who,event))throw new Conflict('渠道消息已用于控制操作');
    if(external&&!messageId.startsWith(MockFragmentPrefix)&&this.fragments.contains(who,event))
      throw new Conflict('此消息已作为模拟片段暂存');
    if(external&&channel==='telegram'){
      const previous=this.db.prepare('SELECT thread FROM tasks WHERE tenant=? AND channel=? AND installation=? AND message_id=?')
        .get(who.tenant,channel,installation,messageId);
      if(previous&&previous.thread!==thread)throw new Conflict('Telegram 更新已绑定其他话题或回复');
    }
    const digest=createHash('sha256').update(JSON.stringify([who.actor,text])).digest('hex');
    const prior=this.db.prepare('SELECT id,digest FROM tasks WHERE tenant=? AND channel=? AND installation=? AND thread=? AND message_id=?')
      .get(who.tenant,channel,installation,thread,messageId);
    if(prior){
      if(this.db.prepare('SELECT 1 FROM task_children WHERE task_id=?').get(prior.id!))
        throw new Conflict('内部子任务不是渠道消息');
      if(prior.digest!==digest||this.isDirectTask(who,String(prior.id))!==direct||this.webProject(who,String(prior.id))!==projectId)throw new Conflict('消息标识已用于不同请求');
      const task=this.get(who,String(prior.id));
      if(!task||task.agentPreference!==agentPreference)throw new Conflict('消息已绑定其他 Agent 声明');
      const externalPrior=this.db.prepare('SELECT 1 FROM external_sources WHERE task_id=?').get(String(prior.id));
      if(Boolean(externalPrior)!==external)throw new Conflict('消息所属接单模式不匹配');
      return {task,duplicate:true};
    }
    const id=randomUUID();
    this.db.prepare(`INSERT INTO tasks(id,tenant,actor,channel,installation,thread,message_id,text,digest,driver_id,state)
      VALUES(?,?,?,?,?,?,?,?,?,?,'queued')`).run(id,who.tenant,who.actor,channel,installation,thread,messageId,text,digest,driverId);
    // Explicit strict mode is additive: it never weakens the server's approval policy.
    const webMock=driverId==='preview-mock'&&!external&&channel===WebChannelSource.channel&&installation===WebChannelSource.installation&&
      thread===WebChannelSource.thread;
    const webStrict=webMock&&this.webApprovalSetting(who).mode==='strict';
    // This snapshot keeps a settings change from silently altering an existing tree.
    if(webMock){
      this.db.prepare('INSERT INTO mock_web_action_budgets VALUES(?,?,0)').run(id,this.webMockActionSetting(who).limit);
      if(this.webMockWatchdogSetting(who).enabled)this.db.prepare('INSERT INTO mock_web_watchdog_roots VALUES(?)').run(id);
    }
    if(webMock&&!direct&&this.webDepthSetting(who).depth===1)
      this.db.prepare('INSERT INTO mock_web_depth_limits VALUES(?,1)').run(id);
    const effectiveTtl=approvalTtlMs??(webStrict?900_000:undefined);
    if(effectiveTtl!==undefined){
      const actionDigest=createHash('sha256').update(JSON.stringify(['start',who.tenant,who.actor,id,driverId,text])).digest('hex');
      this.db.prepare("INSERT INTO approvals(id,task_id,action_digest,expires_at,state) VALUES(?,?,?,?,'pending')")
        .run(randomUUID(),id,actionDigest,Date.now()+effectiveTtl);
    }
    if(direct)this.db.prepare('INSERT INTO mock_direct_tasks VALUES(?)').run(id);
    if(projectId)this.db.prepare('INSERT INTO mock_web_projects VALUES(?,?)').run(id,projectId);
    if(agentPreference)this.db.prepare('INSERT INTO mock_web_agent_preferences VALUES(?,?)').run(id,agentPreference);
    if(external)this.db.prepare('INSERT INTO external_sources VALUES(?)').run(id);
    // The receipt must survive the same commit as the task; returning a task ID is the ack.
    this.db.prepare('INSERT INTO outbox VALUES(?,?,?,?)').run(id+':accepted',id,'accepted','queued');
    return {task:this.get(who,id)!,duplicate:false};
  }
  createMockSchedule(who:Principal,input:unknown){
    const parsed=MockScheduleRequest.parse(input);
    return this.tx(()=>this.schedules.create(who,parsed));
  }
  mockSchedules(who:Principal){return this.schedules.list(who);}
  mockScheduleAttention(who:Principal){return this.schedules.attention(who);}
  mockObserveProposals(who:Principal){return this.schedules.proposals(who);}
  dismissMockObserveProposal(who:Principal,id:string){return this.tx(()=>this.schedules.dismissProposal(who,id));}
  stopMockSchedule(who:Principal,id:string){return this.tx(()=>this.schedules.stop(who,id));}
  tickMockSchedules(approvalTtlMs?:number){
    return this.tx(()=>this.schedules.tick((who,event)=>
      this.receiveInTransaction(who,event,'preview-mock',approvalTtlMs,false).task.id));
  }
  bufferMockFragment(who:Principal,event:Inbound){
    return this.tx(()=>{
      if(this.priorMockControl(who,event))throw new Conflict('渠道消息已用于控制操作');
      return this.fragments.buffer(who,event);
    });
  }
  flushMockFragments(approvalTtlMs?:number){
    return this.tx(()=>this.fragments.flush((who,event)=>
      this.receiveInTransaction(who,event,'preview-mock',approvalTtlMs,true).task.id));
  }
  spawnChild(who:Principal,parentId:string,input:MockChildRequest,driverId:string){
    return this.tx(()=>this.spawnChildInTransaction(who,parentId,input,driverId));
  }
  private spawnChildInTransaction(who:Principal,parentId:string,input:MockChildRequest,driverId:string){

      const parent=this.get(who,parentId);
      if(!parent||parent.driverId!==driverId||
        this.db.prepare('SELECT 1 FROM external_sources WHERE task_id=?').get(parentId))return undefined;
      if(parent.mode==='direct')throw new Conflict('直连模式不允许创建子任务');
      const refs=(input.artifactRefs??[]).map(ref=>ref.slice('artifact://'.length)).sort();
      const existing=this.db.prepare('SELECT task_id FROM task_children WHERE parent_id=? AND request_id=?')
        .get(parentId,input.requestId);
      if(existing){
        const task=this.get(who,String(existing.task_id))!;
        const saved=this.db.prepare('SELECT artifact_id FROM mock_child_inputs WHERE child_id=? ORDER BY artifact_id')
          .all(task.id).map(row=>String(row.artifact_id));
        if(task.text!==input.prompt||JSON.stringify(saved)!==JSON.stringify(refs))throw new Conflict('子任务请求标识已用于不同请求');
        return {id:task.id,duplicate:true};
      }
      const link=this.db.prepare('SELECT root_id,depth FROM task_children WHERE task_id=?').get(parentId);
      const depth=Number(link?.depth??0)+1,rootId=String(link?.root_id??parentId);
      const now=this.now();
      const parentLease=this.db.prepare('SELECT expires_at,deadline FROM child_leases WHERE task_id=?').get(parentId);
      if(parent.state!=='running'||parent.cancelPending||(parentLease&&Number(parentLease.expires_at)<=now))
        throw new Conflict('父任务尚未运行、正在停止或租约已到期');
      if(depth>(parent.childDepthLimit??2))throw new Conflict('超过当前任务树的子任务最大深度');
      // A lifetime tree budget, not a live-count limit, prevents unbounded churn.
      const budget=this.db.prepare('SELECT count(*) AS total FROM task_children WHERE root_id=?').get(rootId);
      if(Number(budget?.total)>=8)throw new Conflict('超过会话树子任务总数');
      for(const artifact of refs){
        const visible=this.db.prepare(`SELECT 1 FROM mock_artifacts x JOIN tasks t ON t.id=x.task_id
          WHERE x.id=? AND t.tenant=? AND t.actor=? AND (t.id=? OR EXISTS(
            SELECT 1 FROM mock_child_inputs s WHERE s.artifact_id=x.id AND s.child_id=?))`)
          .get(artifact,who.tenant,who.actor,parentId,parentId);
        if(!visible)throw new Conflict('产物不在父任务授权范围内');
      }
      this.chargeWebMockAction(parentId);
      const id=randomUUID(),text=input.prompt;
      const digest=createHash('sha256').update(JSON.stringify([who.actor,text])).digest('hex');
      this.db.prepare(`INSERT INTO tasks(id,tenant,actor,channel,installation,thread,message_id,text,digest,driver_id,state)
        VALUES(?,?,?,?,?,?,?,?,?,?,'queued')`).run(id,who.tenant,who.actor,parent.channel,parent.installation,parent.thread,
          'child:'+id,text,digest,driverId);
      this.db.prepare('INSERT INTO task_children VALUES(?,?,?,?,?)').run(id,parentId,rootId,input.requestId,depth);
      const limits=childLeaseAtStart(now,Number(parentLease?.expires_at??Infinity),Number(parentLease?.deadline??Infinity));
      this.db.prepare('INSERT INTO child_leases VALUES(?,?,?)').run(id,limits.expiresAt,limits.deadline);
      for(const ref of refs)this.db.prepare('INSERT INTO mock_child_inputs VALUES(?,?)').run(id,ref);
      // Approval is task-specific. A parent's grant never authorizes execution of a child.
      const actionDigest=createHash('sha256').update(JSON.stringify(['start',who.tenant,who.actor,id,driverId,text,refs])).digest('hex');
      this.db.prepare("INSERT INTO approvals(id,task_id,action_digest,expires_at,state) VALUES(?,?,?,?,'pending')")
        .run(randomUUID(),id,actionDigest,Date.now()+900_000);
      return {id,duplicate:false};
  }
  childInputs(who:Principal,id:string){
    if(!this.ownsTask(who,id))return undefined;
    return this.db.prepare(`SELECT 'artifact://'||a.id AS ref,a.name,a.bytes FROM mock_child_inputs x
      JOIN mock_artifacts a ON a.id=x.artifact_id JOIN tasks t ON t.id=x.child_id
      WHERE t.tenant=? AND t.actor=? AND t.id=? ORDER BY a.id`).all(who.tenant,who.actor,id);
  }
  children(who:Principal,id:string){
    if(!this.ownsTask(who,id))return undefined;
    return this.db.prepare(`SELECT c.task_id AS id,c.depth,t.state,a.state AS approvalState FROM task_children c
      JOIN tasks t ON t.id=c.task_id JOIN approvals a ON a.task_id=t.id
      WHERE c.parent_id=? AND t.tenant=? AND t.actor=? ORDER BY c.task_id`).all(id,who.tenant,who.actor);
  }
  taskTree(who:Principal,id:string,includeMockTiming=false):TreeNode[]{
    // Seed the traversal only from an authorized task, and project metadata rather than task contents.
    const rows=this.db.prepare(`WITH RECURSIVE subtree(id,parentId,depth) AS (
      SELECT id,NULL,0 FROM tasks WHERE id=? AND tenant=? AND actor=?
      UNION ALL SELECT c.task_id,c.parent_id,s.depth+1 FROM subtree s JOIN task_children c ON c.parent_id=s.id
      WHERE s.depth<2
    ) SELECT s.id,s.parentId,s.depth,t.state,a.state AS approvalState
      ${includeMockTiming?',m.started_at AS startedAt,m.settled_at AS settledAt':''} FROM subtree s
      JOIN tasks t ON t.id=s.id LEFT JOIN approvals a ON a.task_id=t.id
      ${includeMockTiming?`LEFT JOIN mock_execution_timings m ON m.task_id=t.id AND t.driver_id='preview-mock'`:''}
      WHERE t.tenant=? AND t.actor=? ORDER BY s.depth,s.id LIMIT 9`)
      .all(id,who.tenant,who.actor,who.tenant,who.actor) as unknown as
        Array<TreeNode&{startedAt?:number|null;settledAt?:number|null}>;
    if(!includeMockTiming)return rows;
    const now=this.now();
    return rows.map(({startedAt,settledAt,...node})=>{
      const end=['running','cancel_requested'].includes(node.state)?now:settledAt;
      if(typeof startedAt!=='number'||!Number.isSafeInteger(startedAt)||startedAt<0||
        typeof end!=='number'||!Number.isSafeInteger(end)||end<startedAt)return node;
      // Report only the observed wall-clock interval, never a guessed provider duration or usage.
      return {...node,mockObservedMs:end-startedAt};
    });
  }
  renewChildLease(who:Principal,id:string){
    return this.tx(()=>{
      const now=this.now();
      const lease=this.db.prepare(`SELECT l.expires_at,l.deadline,t.state,t.cancel_pending,p.expires_at AS parent_expires_at
        FROM child_leases l JOIN tasks t ON t.id=l.task_id JOIN task_children c ON c.task_id=l.task_id
        LEFT JOIN child_leases p ON p.task_id=c.parent_id WHERE l.task_id=? AND t.tenant=? AND t.actor=?`).get(id,who.tenant,who.actor);
      if(!lease)return undefined;
      if(Number(lease.expires_at)<=now||lease.cancel_pending===1||
        !['queued','submitting','running'].includes(String(lease.state)))throw new Conflict('子任务租约不可续期');
      const expiresAt=childLeaseAfterRenewal(now,Number(lease.deadline),Number(lease.parent_expires_at??Infinity));
      this.db.prepare('UPDATE child_leases SET expires_at=? WHERE task_id=?').run(expiresAt,id);
      return {expiresAt};
    });
  }
  expireChildLeases(){
    return this.tx(()=>{
      const rows=this.db.prepare(`SELECT l.task_id AS id,t.tenant,t.actor FROM child_leases l JOIN tasks t ON t.id=l.task_id
        WHERE l.expires_at<=? AND t.cancel_pending=0 AND t.state IN ('queued','submitting','running')
        ORDER BY l.expires_at,l.task_id LIMIT 25`).all(this.now()) as unknown as Array<Principal&{id:string}>;
      for(const {id,...who} of rows)this.cancelSubtree(who,id,true);
      return rows.length;
    });
  }
  private cancelSubtree(who:Principal,id:string,includeSelf:boolean){
    // Called inside the same write transaction as the parent stop/terminal transition.
    const nodes=this.db.prepare(`WITH RECURSIVE descendants(id) AS (
      SELECT ? UNION ALL SELECT c.task_id FROM task_children c JOIN descendants d ON c.parent_id=d.id
    ) SELECT id FROM descendants WHERE ? OR id<>?`).all(id,Number(includeSelf),id);
    for(const node of nodes){
      const taskId=String(node.id);
      this.db.prepare(`UPDATE tasks SET cancel_pending=1,state=CASE WHEN state='queued' THEN 'cancelled'
        WHEN state='running' THEN 'cancel_requested' ELSE state END WHERE id=? AND tenant=? AND actor=?
        AND state IN ('queued','submitting','running','cancel_requested')`).run(taskId,who.tenant,who.actor);
      const task=this.get(who,taskId);
      if(task)this.cancelMockSteering(taskId);
      if(task?.state==='cancelled'){
        this.db.prepare("UPDATE approvals SET state='withdrawn',decided_at=?,decided_by=? WHERE task_id=? AND state='pending'")
          .run(Date.now(),who.actor,taskId);
        this.terminal(taskId,'cancelled');
      }
    }
  }
  // The database is the final approval gate, including concurrent worker ticks.
  begin(who:Principal,id:string){
    return this.db.prepare(`UPDATE tasks SET state='submitting' WHERE id=? AND tenant=? AND actor=? AND state='queued'
      AND NOT EXISTS(SELECT 1 FROM approvals WHERE task_id=tasks.id AND state<>'approved')
      AND NOT EXISTS(SELECT 1 FROM child_leases WHERE task_id=tasks.id AND expires_at<=?)`)
      .run(id,who.tenant,who.actor,this.now()).changes===1;
  }
  private closeGate(id:string,state:'rejected'|'expired',now:number,actor:string|null){
    this.db.prepare("UPDATE approvals SET state=?,decided_at=?,decided_by=? WHERE task_id=? AND state='pending'").run(state,now,actor,id);
    this.db.prepare("UPDATE tasks SET state='cancelled' WHERE id=? AND state='queued'").run(id);
    this.terminal(id,'cancelled');
  }
  expireApproval(who:Principal,id:string,now=Date.now()){
    return this.tx(()=>{
      const task=this.get(who,id);
      if(task?.state!=='queued'||task.approval?.state!=='pending'||task.approval.expiresAt>now)return false;
      this.closeGate(id,'expired',now,null);
      return true;
    });
  }
  decideApproval(who:Principal,id:string,input:ApprovalDecision){
    const result=this.tx(()=>{
      const task=this.get(who,id);
      if(!task)return undefined;
      const gate=task.approval;
      if(!gate||gate.id!==input.approvalId||gate.actionDigest!==input.actionDigest)throw new Conflict('审批不匹配此任务与动作');
      const selected=input.decision==='approve'?'approved':'rejected';
      if(gate.state===selected)return task;
      if(gate.state==='expired')return 'expired' as const;
      if(gate.state!=='pending'||task.state!=='queued')throw new Conflict('审批已关闭，不能更改');
      const now=Date.now();
      if(gate.expiresAt<=now){this.closeGate(id,'expired',now,null);return 'expired' as const;}
      const lease=this.db.prepare('SELECT expires_at FROM child_leases WHERE task_id=?').get(id);
      if(lease&&Number(lease.expires_at)<=this.now()){
        this.cancelSubtree(who,id,true);
        return 'lease-expired' as const;
      }
      if(selected==='rejected')this.closeGate(id,selected,now,who.actor);
      else this.db.prepare("UPDATE approvals SET state='approved',decided_at=?,decided_by=? WHERE task_id=?").run(now,who.actor,id);
      return this.get(who,id);
    });
    // Report expiry after COMMIT so the caller’s conflict cannot roll back the cancellation.
    if(result==='expired')throw new Conflict('审批已过期，任务未执行');
    if(result==='lease-expired')throw new Conflict('子任务租约已过期，任务未执行');
    return result;
  }
  attach(who:Principal,id:string,externalId:string){
    this.tx(()=>{
      const changed=this.db.prepare(`UPDATE tasks SET external_id=?,state=CASE WHEN cancel_pending=1 THEN 'cancel_requested' ELSE 'running' END
        WHERE id=? AND tenant=? AND actor=? AND state='submitting'`).run(externalId,id,who.tenant,who.actor);
      if(changed.changes===0||this.taskState(who,id)!=='running')return;
      const now=this.now();
      if(Number.isSafeInteger(now)&&now>=0)this.db.prepare(`INSERT OR IGNORE INTO mock_execution_timings(task_id,started_at)
        SELECT id,? FROM tasks WHERE id=? AND tenant=? AND actor=? AND driver_id='preview-mock'`)
        .run(now,id,who.tenant,who.actor);
      // On an acknowledged or reconciled start, worker creation shares the root attach transaction.
      this.webPlans.beginWorkers(who,id,(planId,step,prompt)=>{
        const child=this.spawnChildInTransaction(who,id,{requestId:'plan:'+planId+':'+step.id,
          prompt:'Mock plan step '+step.id+' ('+step.node+'): '+prompt},'preview-mock');
        if(!child)throw Error('无法创建已确认的模拟子任务');
        return child.id;
      });
    });
  }
  private priorMockControl(who:Principal,event:Inbound){
    return this.db.prepare(`SELECT actor,thread,task_id AS taskId FROM mock_channel_controls
      WHERE tenant=? AND channel=? AND installation=? AND message_id=?`)
      .get(who.tenant,event.channel,event.installation,event.messageId);
  }
  stopFromMockThread(who:Principal,event:Inbound,id:string){
    if(mockGitHubSource(event))throw new Conflict('GitHub 模拟安装需要专用签名控制');
    return this.tx(()=>this.stopMockThreadInTransaction(who,event,id));
  }
  private stopMockThreadInTransaction(who:Principal,event:Inbound,id:string){
    const prior=this.priorMockControl(who,event);
    if(prior&&(prior.actor!==who.actor||prior.thread!==event.thread||prior.taskId!==id))
      throw new Conflict('渠道控制消息已绑定其他任务或线程');
    const task=this.get(who,id);
    if(!task||task.driverId!=='preview-mock'||task.channel!==event.channel||task.installation!==event.installation||
      task.thread!==event.thread||!this.db.prepare('SELECT 1 FROM external_sources WHERE task_id=?').get(id))
      return undefined;
    if(prior)return {taskId:id,state:task.state,duplicate:true};
    if(this.fragments.contains(who,event)||this.db.prepare('SELECT 1 FROM tasks WHERE tenant=? AND channel=? AND installation=? AND message_id=?')
      .get(who.tenant,event.channel,event.installation,event.messageId))throw new Conflict('渠道消息已用于接单');
    const count=this.db.prepare('SELECT count(*) AS n FROM mock_channel_controls WHERE task_id=?').get(id);
    if(Number(count?.n)>=32)throw new Conflict('模拟渠道控制记录达到上限');
    // The immutable original-thread receipt and the cascade are committed together.
    // The worker separately reconciles an executing task's cancellation.
    this.db.prepare('INSERT INTO mock_channel_controls VALUES(?,?,?,?,?,?,?)')
      .run(who.tenant,event.channel,event.installation,event.messageId,who.actor,event.thread,id);
    this.cancelSubtree(who,id,true);
    return {taskId:id,state:this.taskState(who,id)!,duplicate:false};
  }
  flagCancel(who:Principal,id:string){
    return this.tx(()=>{
      if(!this.ownsTask(who,id))return undefined;
      this.cancelSubtree(who,id,true);
      return this.get(who,id);
    });
  }
  finish(who:Principal,id:string,externalId:string,status:Exclude<RemoteStatus,{state:'running'}>){
    return this.tx(()=>{this.finishInTransaction(who,id,externalId,status);});
  }
  private finishInTransaction(who:Principal,id:string,externalId:string,status:Exclude<RemoteStatus,{state:'running'}>){
    const changed=this.db.prepare(`UPDATE tasks SET state=?,summary=? WHERE id=? AND tenant=? AND actor=? AND external_id=?
      AND state IN ('running','cancel_requested')`).run(status.state,'summary' in status?status.summary:null,id,who.tenant,who.actor,externalId).changes;
    if(changed){
      const now=this.now();
      if(Number.isSafeInteger(now)&&now>=0)this.db.prepare('UPDATE mock_execution_timings SET settled_at=? WHERE task_id=? AND started_at<=?')
        .run(now,id,now);
      this.cancelMockSteering(id);
      this.clearRecovery(who,id);
      this.terminal(id,status.state);
      this.cancelSubtree(who,id,false);
    }
    return changed===1;
  }
  acceptMockAgentStatus(who:Principal,id:string,event:MockTransportEvent,preCompletion=false){
    return this.tx(()=>{
      const task=this.get(who,id);
      if(!task||task.driverId!=='preview-mock'||task.externalId!==event.externalId||
        !['cli','web','vscode'].includes(task.channel)||task.installation===MockScheduleInstallation)return undefined;
      const previous=this.db.prepare('SELECT external_id,seq,state FROM mock_agent_status WHERE task_id=?').get(id);
      if(previous&&previous.external_id!==event.externalId)throw new Conflict('模拟回调不能替换原执行');
      if(previous?.seq===event.seq){
        if(previous.state!==event.state)throw new Conflict('模拟回调序号已用于不同状态');
        return {seq:event.seq,state:task.state,duplicate:true};
      }
      if(event.seq!==Number(previous?.seq??0)+1||!['running','cancel_requested'].includes(task.state))
        throw new Conflict('模拟回调序号或当前执行状态不匹配');
      if(preCompletion){
        if(task.state!=='running'||task.cancelPending||event.state!=='succeeded'||this.mockSteerLeaseExpired(id))
          throw new Conflict('当前模拟执行不能申请完成');
        // An intent has not completed yet. Fence it before either sequence or outcome is committed.
        // Legacy commands have unknown provenance, so hold for those too; status observations bypass this gate.
        const pending=this.db.prepare(`SELECT 1 FROM mock_steering WHERE task_id=? AND origin<>'delegated'
          AND state IN ('pending','sending','review') AND NOT EXISTS(SELECT 1 FROM mock_steering_reviews r
            WHERE r.steering_id=mock_steering.id) LIMIT 1`).get(id);
        if(pending)return {state:'running' as const,completion:'held' as const,reason:'operator-steering' as const};
      }
      this.db.prepare(`INSERT INTO mock_agent_status VALUES(?,?,?,?)
        ON CONFLICT(task_id) DO UPDATE SET seq=excluded.seq,state=excluded.state`)
        .run(id,event.externalId,event.seq,event.state);
      if(event.state!=='running'){
        const status=event.state==='cancelled'?{state:'cancelled' as const}:
          {state:event.state,summary:'模拟签名回调确认，无真实执行内容。'};
        if(!this.finishInTransaction(who,id,event.externalId,status))throw new Conflict('原模拟执行不再可更新');
      }
      return {seq:event.seq,state:event.state==='running'?task.state:event.state,duplicate:false};
    });
  }
  private terminal(id:string,state:RunState){
    if(this.db.prepare('SELECT 1 FROM task_children WHERE task_id=?').get(id))return;
    const outboxId=id+':terminal';
    this.db.prepare('INSERT OR IGNORE INTO outbox VALUES(?,?,?,?)').run(outboxId,id,'terminal',state);
    // Only explicitly admitted external tasks acquire a provider-visible delivery record.
    this.db.prepare(`INSERT OR IGNORE INTO deliveries(id,task_id,state,due_at)
      SELECT ?,task_id,'ready',? FROM external_sources WHERE task_id=?`).run(outboxId,Date.now(),id);
  }
  mockPendingApprovals(who:Principal,thread:string,source:PreviewReceiptScope){
    return this.db.prepare(`SELECT t.id AS taskId,g.id AS approvalId,g.action_digest AS actionDigest,g.expires_at AS expiresAt
      FROM approvals g JOIN tasks t ON t.id=g.task_id JOIN external_sources x ON x.task_id=t.id
      WHERE t.tenant=? AND t.actor=? AND t.channel=? AND t.installation=? AND t.thread=?
      AND g.state='pending' AND g.expires_at>? ORDER BY g.expires_at,g.id LIMIT 25`)
      .all(who.tenant,who.actor,source.channel,source.installation,thread,Date.now());
  }
  mockWebAgentDeclarations(who:Principal){
    return this.db.prepare('SELECT name,declaration FROM mock_web_agent_declarations WHERE tenant=? AND actor=? ORDER BY name LIMIT 32')
      .all(who.tenant,who.actor).map(row=>{
        const declaration=WebMockAgentDeclaration.parse(JSON.parse(String(row.declaration)));
        if(declaration.name!==row.name)throw Error('Agent 声明名称不符');
        return declaration;
      });
  }
  saveMockWebAgentDeclaration(who:Principal,input:WebMockAgentDeclaration){
    const declaration=WebMockAgentDeclaration.parse(input),value=JSON.stringify(declaration);
    return this.tx(()=>{
      const prior=this.db.prepare('SELECT declaration FROM mock_web_agent_declarations WHERE tenant=? AND actor=? AND name=?')
        .get(who.tenant,who.actor,declaration.name);
      if(prior){
        if(prior.declaration!==value)throw new Conflict('不能覆盖已有声明');
        return {name:declaration.name,duplicate:true};
      }
      const count=this.db.prepare('SELECT COUNT(*) AS count FROM mock_web_agent_declarations WHERE tenant=? AND actor=?')
        .get(who.tenant,who.actor);
      if(Number(count?.count)>=32)throw new Conflict('声明数量已达上限');
      this.db.prepare('INSERT INTO mock_web_agent_declarations VALUES(?,?,?,?)').run(who.tenant,who.actor,declaration.name,value);
      return {name:declaration.name,duplicate:false};
    });
  }
  scopedMockChannelResult(who:Principal,id:string,thread:string,source:PreviewReceiptScope){
    const row=this.db.prepare(`SELECT t.state,t.summary FROM tasks t
      JOIN external_sources x ON x.task_id=t.id
      WHERE t.tenant=? AND t.actor=? AND t.id=? AND t.channel=? AND t.installation=? AND t.thread=?
      AND t.driver_id='preview-mock' AND t.state IN ('succeeded','failed') AND t.summary IS NOT NULL`)
      .get(who.tenant,who.actor,id,source.channel,source.installation,thread);
    return row as {state:'succeeded'|'failed';summary:string}|undefined;
  }
  reviewMockReceipts(who:Principal,thread:string,source:PreviewReceiptScope){
    // An ambiguous send is a separate read-only worklist, never a pending mock acknowledgement.
    return this.db.prepare(`SELECT d.id,t.id AS taskId,o.state AS taskState,d.attempts
      FROM deliveries d JOIN tasks t ON t.id=d.task_id JOIN outbox o ON o.id=d.id
      WHERE t.tenant=? AND t.actor=? AND t.channel=? AND t.installation=? AND t.thread=?
        AND d.state='review' ORDER BY d.due_at,d.id LIMIT 50`)
      .all(who.tenant,who.actor,source.channel,source.installation,thread);
  }
  mockReceipts(who:Principal,thread:string,source:PreviewReceiptScope=MockChannelSource){
    return this.db.prepare(`SELECT d.id,t.id AS taskId,o.state FROM deliveries d
      JOIN tasks t ON t.id=d.task_id JOIN outbox o ON o.id=d.id
      WHERE t.tenant=? AND t.actor=? AND t.channel=? AND t.installation=? AND t.thread=?
      AND d.state='ready' AND d.attempts=0 ORDER BY d.due_at,d.id LIMIT 50`)
      .all(who.tenant,who.actor,source.channel,source.installation,thread);
  }
  ackMockReceipt(who:Principal,thread:string,id:string,source:PreviewReceiptScope=MockChannelSource){
    return this.tx(()=>{
      const row=this.db.prepare(`SELECT d.state,d.attempts,d.receipt FROM deliveries d
        JOIN tasks t ON t.id=d.task_id WHERE d.id=? AND t.tenant=? AND t.actor=?
        AND t.channel=? AND t.installation=? AND t.thread=?`).get(id,who.tenant,who.actor,source.channel,source.installation,thread);
      if(!row||row.attempts!==0)return undefined;
      const receipt='mock-local:'+id;
      if(row.state==='sent'&&row.receipt===receipt)return {id,duplicate:true};
      if(row.state!=='ready')return undefined;
      // This only acknowledges explicit local pulls, never a provider delivery lease.
      this.db.prepare("UPDATE deliveries SET state='sent',receipt=? WHERE id=?").run(receipt,id);
      return {id,duplicate:false};
    });
  }
  claimDelivery(scope:ExternalScope,now:number,leaseMs:number,maxAttempts:number){
    return this.tx(()=>{
      const {tenant,channel,installation}=scope;
      const bind=[tenant,channel,installation] as const;
      this.db.prepare(`UPDATE deliveries SET state='review',token=NULL,lease_until=NULL
        WHERE task_id IN (SELECT id FROM tasks WHERE tenant=? AND channel=? AND installation=?)
        AND ((state='leased' AND lease_until<=?) OR (state='ready' AND due_at<=?)) AND attempts>=?`).run(...bind,now,now,maxAttempts);
      const row=this.db.prepare(`SELECT d.id,d.attempts,d.first_attempt_at AS firstAttemptAt,t.id AS taskId,t.tenant,t.actor,t.channel,t.installation,t.thread,o.state AS taskState
        FROM deliveries d JOIN tasks t ON t.id=d.task_id JOIN outbox o ON o.id=d.id WHERE t.tenant=? AND t.channel=? AND t.installation=?
        AND d.attempts<? AND ((d.state='ready' AND d.due_at<=?) OR (d.state='leased' AND d.lease_until<=?))
        ORDER BY d.due_at,d.id LIMIT 1`).get(...bind,maxAttempts,now,now) as unknown as Omit<DeliveryClaim,'token'>|undefined;
      if(!row)return undefined;
      const token=randomUUID();
      this.db.prepare("UPDATE deliveries SET state='leased',lease_until=?,token=?,first_attempt_at=CASE WHEN attempts=0 THEN ? ELSE first_attempt_at END,attempts=attempts+1 WHERE id=?")
        .run(now+leaseMs,token,now,row.id);
      return {...row,token,attempts:row.attempts+1,firstAttemptAt:row.attempts===0?now:row.firstAttemptAt??undefined};
    });
  }
  settleDelivery(id:string,token:string,settlement:DeliverySettlement){
    // A stale dispatcher cannot settle a claim already reclaimed under a new token.
    return this.db.prepare(`UPDATE deliveries SET state=?,receipt=?,due_at=COALESCE(?,due_at),token=NULL,lease_until=NULL
      WHERE id=? AND token=? AND state='leased'`).run(settlement.state,settlement.state==='sent'?settlement.receipt:null,
        settlement.state==='ready'?settlement.dueAt:null,id,token).changes===1;
  }
  deliveryStatus(who:Principal,id:string){
    const row=this.db.prepare(`SELECT d.state,d.receipt,d.attempts FROM deliveries d JOIN tasks t ON t.id=d.task_id
      WHERE t.id=? AND t.tenant=? AND t.actor=?`).get(id,who.tenant,who.actor);
    return row?{state:row.state,receipt:row.receipt,attempts:row.attempts}:undefined;
  }
  claimRecoveryProbe(who:Principal,id:string){
    const now=this.now(),args=[id,who.tenant,who.actor] as const;
    const live="id=? AND tenant=? AND actor=? AND state IN ('submitting','running','cancel_requested')";
    // The normal no-delay path stays read-only. A due delayed probe takes a
    // persisted claim so an overlapping request cannot immediately poll again.
    if(this.db.prepare(`SELECT 1 FROM tasks WHERE ${live}
      AND NOT EXISTS(SELECT 1 FROM recovery_delays d WHERE d.task_id=tasks.id)`).get(...args))return true;
    return this.db.prepare(`UPDATE recovery_delays SET next_at=? WHERE next_at<=?
      AND task_id IN(SELECT id FROM tasks WHERE ${live})`).run(now+recoveryWatchdog.claimMs,now,...args).changes===1;
  }
  deferRecovery(who:Principal,id:string){
    const now=this.now();
    this.tx(()=>{
      // The old delay policy remains unchanged; this records each failed observation exactly as before.
      this.db.prepare(`INSERT INTO recovery_delays(task_id,failures,next_at)
        SELECT id,1,? FROM tasks WHERE id=? AND tenant=? AND actor=? AND state IN ('submitting','running','cancel_requested')
        ON CONFLICT(task_id) DO UPDATE SET failures=MIN(recovery_delays.failures+1,6),
          next_at=?+CASE WHEN recovery_delays.failures+1>=${recoveryWatchdog.failures}
          THEN ${recoveryWatchdog.cooldownMs} ELSE 1000*(1<<recovery_delays.failures) END`).run(now+1000,id,who.tenant,who.actor,now);
      // Only an opted-in Mock tree with a known execution can request a stop.
      // Unknown submit acknowledgements must still be reconciled. A stop intent is never a terminal observation.
      const recorded=this.db.prepare(`INSERT OR IGNORE INTO mock_web_watchdog_stops(task_id)
        SELECT t.id FROM tasks t JOIN recovery_delays d ON d.task_id=t.id
        LEFT JOIN task_children c ON c.task_id=t.id
        JOIN mock_web_watchdog_roots w ON w.root_id=COALESCE(c.root_id,t.id)
        WHERE t.id=? AND t.tenant=? AND t.actor=? AND t.driver_id='preview-mock'
          AND t.state='running' AND t.external_id IS NOT NULL AND d.failures>=3`).run(id,who.tenant,who.actor);
      if(recorded.changes===1)this.cancelSubtree(who,id,true);
    });
  }
  clearRecovery(who:Principal,id:string){
    this.db.prepare(`DELETE FROM recovery_delays WHERE task_id IN(
      SELECT id FROM tasks WHERE id=? AND tenant=? AND actor=?)`).run(id,who.tenant,who.actor);
  }
  runnable(after:string){
    return this.db.prepare(`SELECT t.id,t.tenant,t.actor FROM tasks t LEFT JOIN approvals a ON a.task_id=t.id
      LEFT JOIN recovery_delays d ON d.task_id=t.id
      WHERE t.id>? AND (d.next_at IS NULL OR d.next_at<=?) AND t.state IN ('queued','submitting','running','cancel_requested')
        AND (a.state IS NULL OR a.state='approved' OR a.expires_at<=?)
      ORDER BY t.id LIMIT 25`).all(after,this.now(),Date.now()) as unknown as Array<{id:string;tenant:string;actor:string}>;
  }
  receipts(who:Principal,kind:'terminal'|'accepted'='terminal'){
    return this.db.prepare(`SELECT o.id,o.state,t.channel,t.installation,t.thread FROM outbox o
      JOIN tasks t ON t.id=o.task_id WHERE t.tenant=? AND t.actor=? AND o.kind=? ORDER BY o.rowid`).all(who.tenant,who.actor,kind);
  }
}

export { MockDevices, MockDeviceError } from './mock-device.ts';
export { MockPairing } from './mock-pair.ts';
export type { ExecutionRepository } from './execution-port.ts';
