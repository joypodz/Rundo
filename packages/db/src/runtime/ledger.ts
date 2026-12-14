import {privateSlackRegistration,privateSlackRuleDriver,privateSlackSource,restorePrivateSlackSource,sqlitePrivateSlackRuleMigration,type SlackRuleSlot,type SlackPrivateRuleRoot} from './private-slack-rules.ts';
export {privateSlackRuleDriver} from './private-slack-rules.ts';
import {prepareRateLimitFallbackIntent,type RateLimitFallbackIntentV1} from '@rundo/core';
export {fallbackLaunchDigest} from './fallback-launch.ts';
import {fallbackLaunchDigest,sqliteFallbackLaunches,type FallbackRegistrationCheck} from './fallback-launch.ts';
import {sqliteFallbackConsentRecords} from './fallback-consent.ts';
import type {AcpRefusal} from '@rundo/protocol/execution';
import {localPromptMigration,localPrompts,type PromptHost} from './local-prompts.ts';
import {indexWebSubject,installWorkIndex,workRows} from './work-index.ts';
import {permitsFirstPrompt,scheduleBatch} from '@rundo/core';
import {ruleEnrollmentMigration,runnableRulesSql} from './rule-enrollment.ts';
import {planScopeEvidence} from './plan-scope-evidence.ts';
import {repeatedFailureSql,retryCandidatesSql,verifiedFailurePair} from './repeated-failure.ts';
import {acpRetryMigration,existingRetrySql,matchesRetryReview,replayRetry,retryWrites,type AcpRetryInspection,type AcpRetryReview} from './acp-retry.ts';
import {failedAttemptKey,failedAttemptSql,projectFailedAcpAttempt} from './failed-acp-attempt.ts';
import type {AcpSelectionV1} from '@rundo/protocol/acp-selection';
import {unsentAcpLoginSql,acpSelectionMigration,noUnattachedAcpSelectionSql,runnableAcpSelectionSql,directLocalAcp,sealAcpSelection,explicitStartDigest,readSelectedClaim,type AcpEnrollment} from './acp-selection.ts';
import {feishuReviewsMigration} from './feishu-followup-reviews.ts';
import {sqliteRuntimeMemoryMigration} from '../schema/memory-ddl.ts';
import {checkedInitialPrompt,ownerGlobalRuleScope,permitsSessionTool,type SessionNode,type HandoffPort,type HandoffPlan,type HandoffRetirement} from '@rundo/core';
import {acpLoginRequiredSummary,outputRetention,RemoteStatus} from '@rundo/protocol/execution';
import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {AgentChoice,ApprovalDecision,Inbound,Principal,RunState} from '@rundo/protocol';
import type {Approval,RuntimeExternalSources,Task} from './types.ts';
import type {ExecutionRepository} from './execution-port.ts';
import {sqliteHandoffMigration,acpRetirementMigration,validLocalAcpExit,recentRateLimitSql,type LocalAcpExitRecord,type RecordedAcpRetirement,handoffContext,handoffStartDigest,launchPinSql,approvedLaunchPin,approvedLaunchInput,confirmHandoffLaunch,dueHandoffStartsSql,expiredHandoffApprovalsSql,handoffLinkSql,handoffWorkspaceFreeSql,notUnattachedHandoffSql,type ObserveHandoffLaunch,type LaunchRow,resolveHandoffAdmission,validHandoffPlan,validHandoffRetirement,type HandoffAuthority} from './handoff.ts';
import {originMigration,originValues,originInputKey} from './origins.ts';
import type {OriginRoute} from '@rundo/core';
import {intakeReceiptsMigration,intakeReceiptTtl,type IntakeAvailability} from './intake-receipts.ts';

const hash=(record:unknown)=>createHash('sha256').update(JSON.stringify(record)).digest('hex');
const error=()=>Error('任务状态未确认');
const recoverMs=2000;
const outputId=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const {maxBytes:outputBytes,maxFrames:outputFrames}=outputRetention;
const workspaceName=/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const runtimeUuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
type RootSpec=Readonly<{workspace:string;origin?:OriginRoute;mode:'direct'|'orchestrate';webBodyLength?:number;applyMemories?:boolean;agentChoice?:AgentChoice;acpSelection?:AcpSelectionV1;feishuRegistration?:string;intakeNotice?:IntakeAvailability}>;
type ChildSpec=Readonly<{parent:SessionNode}>;
type SessionSpec=RootSpec|ChildSpec;
export type RuntimeToolActivity=Readonly<{key:string;kind:'read'|'edit'|'search'|'execute'|'fetch';status:'completed'|'failed'}>;
export type RuntimeToolSummary=Readonly<Pick<RuntimeToolActivity,'kind'|'status'>&{count:number}>;
export function validRuntimeToolActivity(event:RuntimeToolActivity){
  return /^[a-f0-9]{64}$/.test(event.key)&&['read','edit','search','execute','fetch'].includes(event.kind)&&
    ['completed','failed'].includes(event.status);
}
export type RuntimeUsage=Readonly<{used:number;size:number;usdMicros?:number}>;
const utcDayMs=86_400_000;
export function validReportedMicros(value:unknown):value is number{
  return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=100_000_000_000;
}
export function validSpentSum(value:unknown):value is number{
  return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
}
export function validRuntimeUsage(event:RuntimeUsage){
  return Number.isSafeInteger(event.used)&&Number.isSafeInteger(event.size)&&event.used>=0&&
    event.size>=1&&event.size<=100_000_000&&event.used<=event.size;
}
export type RuntimeSpendLimit=Readonly<{revision:number;limitCents:number|null}>;
export const maxRuntimeLimitCents=10_000_000;
export function validRuntimeSpendLimit(value:RuntimeSpendLimit){
  return Number.isSafeInteger(value.revision)&&value.revision>=0&&value.revision<=1_000_000&&
    (value.limitCents===null||(Number.isSafeInteger(value.limitCents)&&value.limitCents>=1&&value.limitCents<=maxRuntimeLimitCents));
}
// Compare raw integer micros against exact cents. No rounded display amount participates in a decision.
function spendAllowsStartSql(tenant:string,actor:string,day:string){
  return `NOT EXISTS (SELECT 1 FROM runtime_spend_limits cap
    WHERE cap.tenant=${tenant} AND cap.actor=${actor} AND cap.limit_cents IS NOT NULL
    AND cap.limit_cents*10000 <= (SELECT SUM(s.usd_delta) FROM runtime_reported_spend s
      JOIN runtime_tasks billed ON billed.id=s.task_id AND billed.external_id=s.external_id
      WHERE billed.tenant=cap.tenant AND billed.actor=cap.actor AND s.day=${day}))`;
}
export type RuntimePreferences=Readonly<{revision:number;mode:'direct'|'orchestrate';pane:'session'|'artifacts'|'browser'}>;
export type TimelineItem=Readonly<{seq:number;kind:'task'|'approval'|'cancel'|'output'|'plan'|'handoff';state:string;at:number}>;
type PlanStep=Readonly<{id:string;text:string;enabled:boolean}>;
type PlanDraft=Readonly<{taskId:string;revision:number;digest:string;state:'pending'|'confirmed';steps:PlanStep[]}>;
function planSteps(input:readonly PlanStep[]){
  if(!Array.isArray(input)||input.length<1||input.length>8)throw error();
  const numbers=new Set<string>();
  let bytes=0;
  return input.map(step=>{
    if(!step||!runtimeUuid.test(step.id)||numbers.has(step.id)||typeof step.enabled!=='boolean'||
      typeof step.text!=='string'||!step.text.trim()||Buffer.byteLength(step.text)>3000)throw error();
    numbers.add(step.id);bytes+=Buffer.byteLength(step.text);
    if(bytes>12_000)throw error();
    return {id:step.id,text:step.text,enabled:step.enabled};
  });
}
const phaseFields='id,tenant,actor,channel,installation,thread,message_id AS messageId,text,driver_id AS driverId,state,external_id AS externalId,cancel_pending AS cancelPending,summary';
const ownerFilter='tenant=? AND actor=? AND id=?';
const whoKey=(who:Principal,id:string)=>[who.tenant,who.actor,id] as const;

type LedgerEvents=Readonly<{
  wake?:()=>void;
  /** In the local runtime, commit the terminal state as soon as the receipt
   * and attachment match, then hint the readers. Recovery also uses SQL. */
  projectLocalFinal?:(id:string,channel:string)=>void;
}>;

/** Isolated SQLite production ledger. It does not create the legacy preview schema. */
export class SqliteRuntimeLedger implements ExecutionRepository{
  #fallback?:ReturnType<typeof sqliteFallbackLaunches>;
  readonly #db:DatabaseSync;
  readonly #clock:()=>number;
  readonly #wake?:()=>void;
  readonly #localFinals?:LedgerEvents['projectLocalFinal'];
  readonly #prompts:ReturnType<typeof localPrompts>;
  // A local seek cursor is only a fairness hint. Poll claims and stop intent stay durable.
  readonly #pollAfter=new Map<string,{retry:number;id:string}>();
  readonly #ruleHost?:Readonly<Principal&AcpEnrollment>;
  readonly #slackRules?:Readonly<{slot:SlackRuleSlot;registration:string;current:()=>boolean}>;
  constructor(db:DatabaseSync,clock=Date.now,events?:LedgerEvents|(()=>void),ruleHost?:Readonly<Principal&AcpEnrollment>,
    slackRules?:Readonly<{slot:SlackRuleSlot;current:()=>boolean}>,promptHost?:PromptHost){
    if(slackRules){
      const {slot,current}=slackRules;
      if(!ruleHost||slot.tenant!==ruleHost.tenant||slot.actor!==ruleHost.actor||slot.workspace!==ruleHost.workspace||
        slot.configurationRevision!==ruleHost.configurationRevision)throw error();
      this.#slackRules=Object.freeze({slot:Object.freeze({...slot}),registration:privateSlackRegistration(slot),current});
    }
    if(ruleHost){
      if(!ruleHost.actor||!ruleHost.tenant||!workspaceName.test(ruleHost.workspace)||!(/^[0-9a-f]{64}$/).test(ruleHost.configurationRevision))throw error();
      this.#ruleHost=Object.freeze({...ruleHost});
    }
    this.#db=db;this.#clock=clock;
    this.#wake=typeof events==='function'?events:events?.wake;
    this.#localFinals=typeof events==='object'?events.projectLocalFinal:undefined;
    db.exec(`${sqliteRuntimeMemoryMigration}
    CREATE TABLE IF NOT EXISTS runtime_tasks(
      id TEXT PRIMARY KEY,tenant TEXT NOT NULL,actor TEXT NOT NULL,channel TEXT NOT NULL,
      installation TEXT NOT NULL,thread TEXT NOT NULL,message_id TEXT NOT NULL,text TEXT NOT NULL,
      driver_id TEXT NOT NULL,state TEXT NOT NULL,external_id TEXT,cancel_pending INTEGER NOT NULL DEFAULT 0,
      summary TEXT,retry_at INTEGER NOT NULL DEFAULT 0,
      UNIQUE(tenant,channel,installation,thread,message_id)
    ) WITHOUT ROWID;
    ${intakeReceiptsMigration('runtime_')}
    ${acpSelectionMigration('runtime_')}
    ${acpRetryMigration('runtime_')}
    ${feishuReviewsMigration('runtime_')}
    ${sqliteHandoffMigration}
    ${acpRetirementMigration('runtime_')}
    CREATE TABLE IF NOT EXISTS runtime_memory_submission(
      task_id TEXT PRIMARY KEY REFERENCES runtime_tasks(id) ON DELETE CASCADE, input_digest TEXT NOT NULL
    ) WITHOUT ROWID;
    ${ruleEnrollmentMigration}
    ${localPromptMigration}
    CREATE TABLE IF NOT EXISTS runtime_approvals(
      id TEXT PRIMARY KEY,task_id TEXT NOT NULL UNIQUE,action_digest TEXT NOT NULL,expires_at INTEGER NOT NULL,state TEXT NOT NULL
    ) WITHOUT ROWID;
    ${originMigration('runtime_')}
    ${slackRules?sqlitePrivateSlackRuleMigration:''}
    CREATE TABLE IF NOT EXISTS runtime_clock(
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), watermark INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO runtime_clock VALUES(1,0);
    CREATE TABLE IF NOT EXISTS runtime_incomplete_output(
      task_id TEXT NOT NULL REFERENCES runtime_tasks(id) ON DELETE CASCADE,
      external_id TEXT NOT NULL, PRIMARY KEY(task_id,external_id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS runtime_output(
      task_id TEXT NOT NULL,seq INTEGER NOT NULL,external_id TEXT NOT NULL,
      message_id TEXT NOT NULL,body TEXT NOT NULL,size INTEGER NOT NULL,
      PRIMARY KEY(task_id,seq)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS runtime_session_nodes(
      task_id TEXT PRIMARY KEY,root_id TEXT NOT NULL,parent_id TEXT,workspace TEXT NOT NULL,
      mode TEXT NOT NULL,depth INTEGER NOT NULL CHECK(depth BETWEEN 0 AND 2),
      CHECK((depth=0 AND parent_id IS NULL AND root_id=task_id) OR
            (depth>0 AND parent_id IS NOT NULL AND root_id<>task_id))
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS runtime_session_parent ON runtime_session_nodes(parent_id);
    CREATE TABLE IF NOT EXISTS runtime_plan_drafts(
      task_id TEXT PRIMARY KEY,revision INTEGER NOT NULL CHECK(revision>=1 AND revision<=128),
      digest TEXT NOT NULL,steps TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('pending','confirmed'))
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS runtime_plan_scope_reviews(
      task_id TEXT PRIMARY KEY REFERENCES runtime_plan_drafts(task_id),tenant TEXT NOT NULL,actor TEXT NOT NULL,
      workspace TEXT NOT NULL,revision INTEGER NOT NULL,plan_digest TEXT NOT NULL
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS runtime_final_receipts(
      task_id TEXT NOT NULL,external_id TEXT NOT NULL,status TEXT NOT NULL,
      PRIMARY KEY(task_id,external_id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS runtime_tool_activity(
      task_id TEXT NOT NULL REFERENCES runtime_tasks(id) ON DELETE CASCADE,external_id TEXT NOT NULL,tool_key TEXT NOT NULL,
      kind TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(task_id,external_id,tool_key)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS runtime_reported_spend(
      task_id TEXT NOT NULL REFERENCES runtime_tasks(id) ON DELETE CASCADE,external_id TEXT NOT NULL,
      day INTEGER NOT NULL,usd_delta INTEGER NOT NULL CHECK(usd_delta>=0),PRIMARY KEY(task_id,external_id,day)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS runtime_spend_limits(
      tenant TEXT NOT NULL,actor TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
      limit_cents INTEGER CHECK(limit_cents BETWEEN 1 AND 10000000),PRIMARY KEY(tenant,actor)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS runtime_context_usage(
      task_id TEXT NOT NULL REFERENCES runtime_tasks(id) ON DELETE CASCADE,external_id TEXT NOT NULL,
      used INTEGER NOT NULL,size INTEGER NOT NULL,PRIMARY KEY(task_id,external_id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS runtime_preferences(
      tenant TEXT NOT NULL,actor TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
      mode TEXT NOT NULL CHECK(mode IN ('direct','orchestrate')),
      pane TEXT NOT NULL CHECK(pane IN ('session','artifacts','browser')),
      PRIMARY KEY(tenant,actor)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS runtime_timeline(
      task_id TEXT NOT NULL,seq INTEGER NOT NULL,kind TEXT NOT NULL,state TEXT NOT NULL,
      at INTEGER NOT NULL,PRIMARY KEY(task_id,seq),
      UNIQUE(task_id,kind,state),FOREIGN KEY(task_id) REFERENCES runtime_tasks(id) ON DELETE CASCADE
    ) WITHOUT ROWID;`);
    this.#prompts=localPrompts(db,promptHost);
    installWorkIndex(db);
    // Record only durable transitions, atomically with the update that established the evidence.
    // Existing rows are not backfilled with invented timestamps.
    db.exec(`DROP TRIGGER IF EXISTS runtime_timeline_output_first;
      DROP TRIGGER IF EXISTS runtime_timeline_task_state;
      DROP TRIGGER IF EXISTS runtime_timeline_task_cancel;
      CREATE TRIGGER IF NOT EXISTS runtime_timeline_task_transition
        AFTER UPDATE OF state,cancel_pending,external_id ON runtime_tasks
        BEGIN
          INSERT OR IGNORE INTO runtime_timeline SELECT NEW.id,1+COALESCE(
            (SELECT MAX(seq) FROM runtime_timeline WHERE task_id=NEW.id),0),'cancel','requested',
            CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE OLD.cancel_pending=0 AND NEW.cancel_pending=1;
          INSERT OR IGNORE INTO runtime_timeline SELECT NEW.id,1+COALESCE(
            (SELECT MAX(seq) FROM runtime_timeline WHERE task_id=NEW.id),0),'task',NEW.state,
            CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE OLD.state<>NEW.state;
          INSERT OR IGNORE INTO runtime_timeline SELECT NEW.id,1+COALESCE(
            (SELECT MAX(seq) FROM runtime_timeline WHERE task_id=NEW.id),0),'output','attached',
            CAST(unixepoch('subsec')*1000 AS INTEGER)
          WHERE NEW.external_id IS NOT NULL AND NEW.external_id IS NOT OLD.external_id AND
            EXISTS(SELECT 1 FROM runtime_output WHERE task_id=NEW.id AND external_id=NEW.external_id);
        END;`);
    for(const [name,action,table,key,kind,state,condition] of [
      ['task_begin','INSERT','runtime_tasks','NEW.id','task','NEW.state',''],
      ['approval_open','INSERT','runtime_approvals','NEW.task_id','approval','NEW.state',''],
      ['approval_change','UPDATE OF state','runtime_approvals','NEW.task_id','approval','NEW.state','WHEN OLD.state<>NEW.state'],
      ['output_matched','INSERT','runtime_output','NEW.task_id','output',"'attached'",
        'WHEN EXISTS(SELECT 1 FROM runtime_tasks WHERE id=NEW.task_id AND external_id=NEW.external_id)'],
      ['plan_confirmed','UPDATE OF state','runtime_plan_drafts','NEW.task_id','plan','NEW.state',"WHEN OLD.state<>NEW.state AND NEW.state='confirmed'"],
    ]){
      db.exec(`CREATE TRIGGER IF NOT EXISTS runtime_timeline_${name} AFTER ${action} ON ${table} ${condition}
        BEGIN
          INSERT OR IGNORE INTO runtime_timeline VALUES(${key},
            1+COALESCE((SELECT MAX(seq) FROM runtime_timeline WHERE task_id=${key}),0),'${kind}',${state},
            CAST(unixepoch('subsec')*1000 AS INTEGER));
        END;`);
    }
  }
  spendLimit(who:Principal):RuntimeSpendLimit{
    const row=this.#db.prepare('SELECT revision,limit_cents AS limitCents FROM runtime_spend_limits WHERE tenant=? AND actor=?')
      .get(who.tenant,who.actor);
    return row?row as unknown as RuntimeSpendLimit:{revision:0,limitCents:null};
  }
  saveSpendLimit(who:Principal,input:RuntimeSpendLimit):RuntimeSpendLimit|undefined{
    if(!validRuntimeSpendLimit(input))throw error();
    return this.#tx(()=>{
      const before=this.spendLimit(who);
      if(before.revision!==input.revision)return;
      if(before.limitCents===input.limitCents)return before;
      if(input.revision>=1_000_000)throw error();
      const revision=input.revision+1;
      this.#db.prepare(`INSERT INTO runtime_spend_limits VALUES(?,?,?,?)
        ON CONFLICT(tenant,actor) DO UPDATE SET revision=excluded.revision,limit_cents=excluded.limit_cents`)
        .run(who.tenant,who.actor,revision,input.limitCents);
      return {revision,limitCents:input.limitCents};
    });
  }
  preferences(who:Principal):RuntimePreferences{
    const row=this.#db.prepare('SELECT revision,mode,pane FROM runtime_preferences WHERE tenant=? AND actor=?').get(who.tenant,who.actor);
    return row?row as unknown as RuntimePreferences:{revision:0,mode:'direct',pane:'session'};
  }
  savePreferences(who:Principal,input:RuntimePreferences):RuntimePreferences|undefined{
    return this.#tx(()=>{
      const current=this.preferences(who);
      if(input.revision!==current.revision)return undefined;
      if(input.mode===current.mode&&input.pane===current.pane)return current;
      if(input.revision>=1_000_000)throw error();
      const revision=current.revision+1;
      // Preferences are UI defaults only: no settings change grants runtime permissions.
      this.#db.prepare(`INSERT INTO runtime_preferences(tenant,actor,revision,mode,pane) VALUES(?,?,?,?,?)
        ON CONFLICT(tenant,actor) DO UPDATE SET revision=excluded.revision,mode=excluded.mode,pane=excluded.pane`)
        .run(who.tenant,who.actor,revision,input.mode,input.pane);
      return {...input,revision};
    });
  }
  timeline(who:Principal,id:string){
    return this.#db.prepare(`SELECT e.seq,e.kind,e.state,e.at FROM runtime_timeline e
      JOIN runtime_tasks t ON t.id=e.task_id
      WHERE t.tenant=? AND t.actor=? AND t.id=? AND NOT(e.kind='output' AND e.state='available')
      ORDER BY e.seq LIMIT 64`)
      .all(...whoKey(who,id)) as unknown as TimelineItem[];
  }
  recordAcpRetirement(who:Principal,proof:LocalAcpExitRecord){
    if(!validLocalAcpExit(who,proof))return false;
    return this.#tx(()=>{
      const source=this.get(who,proof.runId);
      const receipt=this.#db.prepare('SELECT status FROM runtime_final_receipts WHERE task_id=? AND external_id=?')
        .get(proof.runId,proof.externalId);
      if(!source||!(source.externalId===proof.externalId||source.state==='submitting'&&source.externalId===null)||
        this.sessionNode(who,source.id)?.workspace!==proof.workspace||
        typeof receipt?.status!=='string'||proof.issue&&(source.cancelPending!==0||JSON.parse(receipt.status).state!=='failed'))
        return false;
      const inserted=this.#db.prepare(`INSERT OR IGNORE INTO runtime_acp_retirements VALUES(?,?,?,?,?)`)
        .run(source.id,proof.externalId,proof.workspace,proof.sessionId,proof.receiptId);
      // Never retrofit a config revision onto an existing, older receipt.
      if(inserted.changes===1&&proof.sourceConfigurationRevision)
        this.#db.prepare('INSERT INTO runtime_acp_retirement_configs VALUES(?,?)').run(source.id,proof.sourceConfigurationRevision);
      if(inserted.changes===1&&proof.issue)
        this.#db.prepare('INSERT INTO runtime_acp_rate_limits VALUES(?,?)').run(source.id,this.#now());
      const saved=this.#db.prepare(`SELECT c.revision,v.observed_at FROM runtime_acp_retirements r
        LEFT JOIN runtime_acp_retirement_configs c ON c.task_id=r.task_id
      LEFT JOIN runtime_acp_rate_limits v ON v.task_id=r.task_id
        WHERE r.task_id=? AND r.external_id=? AND r.workspace=? AND r.session_id=? AND r.receipt_id=?`)
        .get(source.id,proof.externalId,proof.workspace,proof.sessionId,proof.receiptId);
      return saved!==undefined&&(saved.revision??undefined)===proof.sourceConfigurationRevision&&
        (saved.observed_at!==null)===(proof.issue==='rate-limited');
    });
  }
  acpRetirement(who:Principal,id:string):RecordedAcpRetirement|undefined{
    const task=this.get(who,id);
    if(!task?.externalId||!['succeeded','failed','cancelled'].includes(task.state))return;
    const row=this.#db.prepare(`SELECT r.workspace,r.receipt_id,c.revision,v.observed_at FROM runtime_acp_retirements r
      LEFT JOIN runtime_acp_retirement_configs c ON c.task_id=r.task_id
      LEFT JOIN runtime_acp_rate_limits v ON v.task_id=r.task_id WHERE r.task_id=? AND r.external_id=?`)
      .get(id,task.externalId);
    if(typeof row?.workspace!=='string'||typeof row.receipt_id!=='string'||this.sessionNode(who,id)?.workspace!==row.workspace)return;
    return {scope:{tenant:who.tenant,owner:who.actor,threadId:task.thread,workspace:row.workspace},sessionId:id,
      attemptId:task.externalId,receiptId:row.receipt_id,state:'confirmed-stopped',backgroundClear:true,
      ...(typeof row.revision==='string'?{sourceConfigurationRevision:row.revision}:{}),
      ...(typeof row.observed_at==='number'?{rateLimitedAt:row.observed_at}:{})};
  }

  failedAcpAttempt(who:Principal,id:string,enrollment:AcpEnrollment){
    const params=failedAttemptKey(who,id,enrollment);
    if(!params)return;
    return projectFailedAcpAttempt(this.#db.prepare(failedAttemptSql('runtime_')).get(...params));
  }
  inspectAcpRetry(who:Principal,id:string,enrollment:AcpEnrollment):AcpRetryInspection|undefined{
      const proof=this.failedAcpAttempt(who,id,enrollment);
      if(!proof)return;
      const old=this.#db.prepare(existingRetrySql('runtime_')).get(id,id);
      if(old){const receipt=replayRetry(old,proof);return receipt?{kind:'existing',proof,receipt}:undefined;}
      // A supplement or child changes the intent. Never synthesize a compound prompt by
      // re-reading history, and never silently omit these instructions from a "retry".
      if(this.#db.prepare('SELECT 1 FROM runtime_session_nodes WHERE parent_id=? LIMIT 1').get(id)||
        this.#db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='runtime_followups'").get()&&
        this.#db.prepare('SELECT 1 FROM runtime_followups WHERE task_id=? LIMIT 1').get(id))return;
      const task=this.get(who,id),pin=task&&this.#selectedClaim(who,task);
      if(!task||!pin||pin.selection.permission==='full'||pin.selection.effort?.value==='persistent'||
        pin.selection.configurationRevision!==proof.configurationRevision)return;
      return {kind:'ready',proof,text:task.text,selection:pin.selection};
  }
  createPendingAcpRetry(who:Principal,id:string,enrollment:AcpEnrollment,review:AcpRetryReview){
    return this.#tx(()=>{
      const item=this.inspectAcpRetry(who,id,enrollment);
      if(!item||!matchesRetryReview(item.proof,review))return;
      if(item.kind==='existing')return item.receipt;
      const {writes,receipt}=retryWrites('runtime_',item.proof,item.text,item.selection,this.#now());
      for(const [sql,params] of writes)this.#db.prepare(sql).run(...params);
      return receipt;
    });
  }
  recentFailedRetries(who:Principal,scope:AcpEnrollment,after:string){
    return this.#tx(()=>this.#db.prepare(retryCandidatesSql('runtime_'))
      .all(who.tenant,who.actor,scope.workspace,scope.configurationRevision,after,this.#now()).map(r=>String(r.id)));
  }
  #hasRepeatedFailure(who:Principal,id:string,scope:AcpEnrollment){
    const params=failedAttemptKey(who,id,scope);
    if(!params)return false;
    const followups=!!this.#db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='runtime_followups'").get();
    return verifiedFailurePair(this.#db.prepare(repeatedFailureSql('runtime_',followups)).all(...params),this.#clock());
  }
  recentAcpRateLimits(who:Principal,driver:string,revision:string,since:number,due:boolean){
    return this.#db.prepare(recentRateLimitSql('runtime_',due)).all(who.tenant,who.actor,driver,revision,since)
      .map(row=>String(row.id));
  }

  handoffRevision(who:Principal,id:string){
    if(!this.get(who,id))return undefined;
    return Number(this.#db.prepare('SELECT COALESCE(MAX(seq),0) AS revision FROM runtime_timeline WHERE task_id=?')
      .get(id)?.revision);
  }
  /**
   * Durable queue adapter only. The server must supply permission/pinned enrollment and real
   * retirement evidence. Successors are approval tasks, not a direct Worker launch.
   */
  handoffPort(principal:Principal,authority:HandoffAuthority,grant?:Awaited<ReturnType<typeof prepareRateLimitFallbackIntent>>):HandoffPort{
    const who=Object.freeze({...principal});
    const sourceFor=(plan:HandoffPlan)=>{
      if(!validHandoffPlan(who,plan)||plan.reason==='repeated-failure'&&(!authority.retiredOnly||
        !this.#hasRepeatedFailure(who,plan.fromSessionId,{workspace:plan.scope.workspace,
          configurationRevision:plan.sourceConfigurationRevision})))return;
      if(this.#db.prepare('SELECT 1 FROM runtime_acp_retry_links WHERE source_id=?').get(plan.fromSessionId))return;
      const source=this.get(who,plan.fromSessionId),node=this.sessionNode(who,plan.fromSessionId),approval=source?.approval;
      if(!source||!node||node.workspace!==plan.scope.workspace||source.thread!==plan.scope.threadId||
        source.externalId!==plan.fromAttemptId||approval?.state!=='approved')return;
      const binding=resolveHandoffAdmission(authority,plan,source.driverId);
      if(!binding)return;
      return {source,binding};
    };
    return Object.freeze<HandoffPort>({
      authorize:async plan=>Boolean(sourceFor(plan)),
      reserve:async plan=>this.#tx(()=>{
        const permitted=sourceFor(plan);
        if(!permitted)return {kind:'blocked'};
        const prior=this.#db.prepare('SELECT * FROM runtime_handoffs WHERE source_id=?').get(plan.fromSessionId);
        const isTerminal=['succeeded','failed','cancelled'].includes(permitted.source.state);
        const retired=isTerminal&&this.acpRetirement(who,plan.fromSessionId)?.sourceConfigurationRevision===plan.sourceConfigurationRevision;
        if(authority.retiredOnly&&!retired)return {kind:'blocked'};
        if(prior){
          if(prior.plan_digest!==plan.digest||prior.source_attempt!==plan.fromAttemptId||
            prior.target_driver!==permitted.binding.targetDriverId)return {kind:'blocked'};
          if(typeof prior.successor_id==='string')return {kind:'replayed',
            receipt:{digest:plan.digest,threadId:plan.scope.threadId,successorId:prior.successor_id}};
          // Re-enter only this same fenced plan when retirement is already a durable fact.
          if(authority.retiredOnly&&retired&&typeof prior.fence==='string'&&this.handoffRevision(who,plan.fromSessionId)===plan.sourceRevision)
            return {kind:'acquired',fence:prior.fence};
          return {kind:'blocked'};
        }
        if(isTerminal&&!retired)return {kind:'blocked'};
        if(!['running','cancel_requested','succeeded','failed','cancelled'].includes(permitted.source.state)||
          this.handoffRevision(who,plan.fromSessionId)!==plan.sourceRevision)return {kind:'blocked'};
        const fence=randomUUID();
        if(authority.retiredOnly)return {kind:'acquired',fence};
        this.#db.prepare('INSERT INTO runtime_handoffs(source_id,source_attempt,plan_digest,fence,target_driver) VALUES(?,?,?,?,?)')
          .run(plan.fromSessionId,plan.fromAttemptId,plan.digest,fence,permitted.binding.targetDriverId);
        return {kind:'acquired',fence};
      }),
      retire:authority.retire,
      enqueue:async (plan,fence,proof)=>this.#tx(()=>{
        const permitted=sourceFor(plan);
        const prior=this.#db.prepare('SELECT * FROM runtime_handoffs WHERE source_id=?').get(plan.fromSessionId);
        const retirement=this.acpRetirement(who,plan.fromSessionId);
        if(!permitted||!['succeeded','failed','cancelled'].includes(permitted.source.state)||
          !validHandoffRetirement(who,plan,proof)||retirement?.receiptId!==proof.receiptId||retirement.sourceConfigurationRevision!==plan.sourceConfigurationRevision)return;
        if(prior?(prior.plan_digest!==plan.digest||prior.source_attempt!==plan.fromAttemptId||
          prior.fence!==fence||prior.target_driver!==permitted.binding.targetDriverId||prior.successor_id!==null):
          (!authority.retiredOnly||!runtimeUuid.test(fence)||this.handoffRevision(who,plan.fromSessionId)!==plan.sourceRevision))return;
        const terminal=this.#db.prepare('SELECT status FROM runtime_final_receipts WHERE task_id=? AND external_id=?')
          .get(plan.fromSessionId,plan.fromAttemptId);
        if(typeof terminal?.status!=='string')return;
        const saved=RemoteStatus.safeParse(JSON.parse(terminal.status));
        if(!saved.success||saved.data.state!==permitted.source.state)return;
        const anotherWriter=this.#db.prepare(`SELECT 1 FROM runtime_tasks t JOIN runtime_session_nodes n ON n.task_id=t.id
          WHERE t.tenant=? AND t.actor=? AND n.workspace=? AND t.id<>?
            AND t.state IN ('submitting','running','cancel_requested') LIMIT 1`)
          .get(who.tenant,who.actor,plan.scope.workspace,plan.fromSessionId);
        if(anotherWriter)return;
        if(plan.artifacts.length){
          if(!this.#db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='runtime_artifacts'").get())return;
          const find=this.#db.prepare('SELECT 1 FROM runtime_artifacts WHERE task_id=? AND id=? AND sha256=?');
          if(plan.artifacts.some(a=>!find.get(plan.fromSessionId,a.id,a.sha256)))return;
        }
        const active=grant&&this.#fallback;
        if(grant){
          const i=grant.intent,now=this.#now(),source=this.get(who,i.sourceTaskId);
          const row=active?.one(who,i.sourceTaskId,'primary_id'),s=active?.source(who,i.sourceTaskId);
          if(!active||!row||row.state!=='armed'||row.digest!==fallbackLaunchDigest(grant.digest)||
            !active.current(who,i)||!active.quiet(i.sourceTaskId)||!this.#fallbackPolicy(who,now)||
            !s||s.approvalId!==i.sourceApprovalId||s.actionDigest!==i.sourceActionDigest||!source?.externalId||
            plan.reason!=='provider-unavailable'||plan.previousSummary!==''||plan.artifacts.length||
            plan.nextInstruction!==i.instruction||s.workspace!==plan.scope.workspace||
            plan.targetAgentId!==i.targetAgentId||plan.fromAgentId!==i.sourceAgentId||plan.fromSessionId!==i.sourceTaskId||
            plan.sourceConfigurationRevision!==i.sourceRevision||plan.targetConfigurationRevision!==i.targetRevision||
            plan.effectiveAccess!==i.access||retirement.rateLimitedAt===undefined||
            !grant.matches({consent:{state:'unused',digest:grant.digest,approvedAt:row.approved_at},
              source:{scope:plan.scope,driverId:source.driverId,agentId:plan.fromAgentId,revision:plan.sourceConfigurationRevision,
                access:plan.effectiveAccess,modelSelection:null,origin:'web-direct-root',taskId:source.id,approvalId:s.approvalId,
                actionDigest:s.actionDigest,approvalState:s.approvalState,approvalExpiresAt:s.expiresAt,state:s.state,
                cancelPending:s.cancelled!==0,externalId:source.externalId},
              target:{scope:plan.scope,driverId:permitted.binding.targetDriverId,agentId:plan.targetAgentId,
                revision:plan.targetConfigurationRevision,access:plan.effectiveAccess,modelSelection:null},
              exit:{kind:'sealed-429',taskId:retirement.sessionId,externalId:retirement.attemptId,retirementId:retirement.receiptId,
                scope:retirement.scope,revision:retirement.sourceConfigurationRevision,observedAt:retirement.rateLimitedAt}},now))return;
        }
        // Read-only retirement does not need a durable preflight lock. Publish the fence and
        // successor in this transaction, so a transient competing writer cannot strand a draft.
        if(!prior)this.#db.prepare('INSERT INTO runtime_handoffs(source_id,source_attempt,plan_digest,fence,target_driver) VALUES(?,?,?,?,?)')
          .run(plan.fromSessionId,plan.fromAttemptId,plan.digest,fence,permitted.binding.targetDriverId);
        // Copy the trusted origin from the source task. Separate instruction from prior context.
        const created=this.#createTask(who,{channel:permitted.source.channel,installation:permitted.source.installation,
          thread:permitted.source.thread,messageId:'handoff:'+fence,text:plan.nextInstruction},
          permitted.binding.targetDriverId,900_000,{mode:'direct',workspace:plan.scope.workspace});
        const gate=created.task.approval;
        if(created.duplicate||!gate)throw error();
        const context=handoffContext(plan);
        const actionDigest=handoffStartDigest({tenant:who.tenant,actor:who.actor,workspace:plan.scope.workspace,
          thread:permitted.source.thread,channel:permitted.source.channel,installation:permitted.source.installation,
          id:created.task.id,driverId:permitted.binding.targetDriverId,instruction:created.task.text,
          approvalId:gate.id,expiresAt:grant?.intent.expiresAt??gate.expiresAt,sourceId:plan.fromSessionId,sourceAttempt:plan.fromAttemptId,
          retirementReceipt:proof.receiptId,planDigest:plan.digest,context});
        this.#db.prepare('UPDATE runtime_approvals SET action_digest=? WHERE id=?').run(actionDigest,gate.id);
        if(this.#db.prepare(`UPDATE runtime_handoffs SET successor_id=?,retirement_receipt=?,context_json=?
          WHERE source_id=? AND fence=? AND successor_id IS NULL`)
          .run(created.task.id,proof.receiptId,context,plan.fromSessionId,fence).changes!==1)throw error();
        if(grant){
          // Bind the independently reviewed bytes to one exact successor. The existing
          // approval/claim checks still apply. No source approval can ever be enlarged.
          if(this.#db.prepare(`UPDATE runtime_fallback_launches SET state='assigned',successor=?
            WHERE primary_id=? AND state='armed' AND successor IS NULL AND digest=?`)
            .run(created.task.id,plan.fromSessionId,fallbackLaunchDigest(grant.digest)).changes!==1||
            this.#db.prepare("UPDATE runtime_approvals SET state='approved',expires_at=? WHERE id=? AND state='pending' AND action_digest=?")
            .run(grant.intent.expiresAt,gate.id,actionDigest).changes!==1)throw error();
        }
        this.#db.prepare(`INSERT INTO runtime_timeline
          SELECT ?,1+COALESCE(MAX(seq),0),'handoff','queued',? FROM runtime_timeline WHERE task_id=?`)
          .run(plan.fromSessionId,this.#now(),plan.fromSessionId);
        return {digest:plan.digest,threadId:permitted.source.thread,successorId:created.task.id};
      }),
    });
  }
  /** Worker-only projection; does not claim or start a successor. */
  handoffLaunchPin(who:Principal,id:string){
    const row=this.#db.prepare(launchPinSql('runtime_')).get(...whoKey(who,id)) as LaunchRow|undefined;
    return approvedLaunchPin(row,this.#clock());
  }
  expireHandoffApprovals(who:Principal,driverId:string){
    return this.#tx(()=>{
      const rows=this.#db.prepare(expiredHandoffApprovalsSql('runtime_')).all(who.tenant,who.actor,driverId,this.#now());
      for(const {id} of rows){
        this.#db.prepare("UPDATE runtime_approvals SET state='expired' WHERE task_id=?").run(String(id));
        this.#db.prepare("UPDATE runtime_tasks SET state='cancelled' WHERE "+ownerFilter).run(...whoKey(who,String(id)));
      }
      return rows.length;
    });
  }
  dueHandoffStarts(who:Principal,driverId:string,after:string,limit:number){
    if(!Number.isSafeInteger(limit)||limit<1||limit>16||after.length>36)throw error();
    return this.#db.prepare(dueHandoffStartsSql('runtime_')).all(who.tenant,who.actor,driverId,after,this.#now(),limit)
      .map(row=>String(row.id));
  }
  handoffLink(who:Principal,id:string,targetDriver:string,direction:'next'|'previous'){
    return this.#db.prepare(handoffLinkSql('runtime_',direction)).get(...whoKey(who,id),targetDriver) as
      {id:string;state:RunState}|undefined;
  }
  handoffReview(who:Principal,id:string){
    const row=this.#db.prepare(launchPinSql('runtime_','review')).get(...whoKey(who,id)) as LaunchRow|undefined;
    return approvedLaunchInput(row,this.#clock());
  }
  handoffLaunchInput(who:Principal,id:string){
    const row=this.#db.prepare(launchPinSql('runtime_','claim')).get(...whoKey(who,id)) as LaunchRow|undefined;
    const input=approvedLaunchInput(row,this.#clock());
    if(!input||!this.#fallback?.one(who,id,'successor'))return input;
    if(!this.#fallback.allowAssigned(who,id,this.#clock(),'assigned'))return;
    return {...input,exactFallback:true as const};
  }
  /** Dedicated one-shot claim. No Web or generic queue caller can start this task. */
  beginHandoff(who:Principal,id:string,observe:ObserveHandoffLaunch){
    return this.#tx(()=>{
      const now=this.#now();
      const row=this.#db.prepare(launchPinSql('runtime_','claim')).get(...whoKey(who,id)) as LaunchRow|undefined;
      const pin=approvedLaunchPin(row,now);
      if(!pin||!confirmHandoffLaunch(pin,observe,()=>Math.max(this.#clock(),now)))return;
      const special=!!this.#fallback?.one(who,id,'successor');
      if(special&&!this.#fallback?.allowAssigned(who,id,now,'assigned'))return;
      if(special)this.#db.prepare('UPDATE runtime_fallback_launches SET permit=1 WHERE successor=?').run(id);
      const started=this.#db.prepare(`UPDATE runtime_tasks SET state='submitting' WHERE ${ownerFilter}
        AND ${spendAllowsStartSql('runtime_tasks.tenant','runtime_tasks.actor','?')}
        AND ${handoffWorkspaceFreeSql('runtime_',false)}`).run(...whoKey(who,id),Math.floor(now/utcDayMs)).changes===1;
      if(special)this.#db.prepare('UPDATE runtime_fallback_launches SET permit=0 WHERE successor=?').run(id);
      if(!started)return;
      const claimId=randomUUID();
      this.#db.prepare('INSERT INTO runtime_handoff_launch_claims(successor_id,claim_id,action_digest) VALUES (?,?,?)').run(id,claimId,pin.actionDigest);
      return claimId;
    });
  }
  /** Consume the launch authorization once. Never retry spawning after a lost result. */
  authorizeHandoffLaunch(who:Principal,id:string,claimId:string,observe:ObserveHandoffLaunch){
    return this.#tx(()=>{
      const now=this.#now();
      const row=this.#db.prepare(launchPinSql('runtime_','verify')).get(...whoKey(who,id),claimId) as LaunchRow|undefined;
      const pin=approvedLaunchPin(row,now);
      if(!pin||!confirmHandoffLaunch(pin,observe,()=>Math.max(this.#clock(),now)))return false;
      const special=!!this.#fallback?.one(who,id,'successor');
      if(special&&(!this.#fallback?.allowAssigned(who,id,now,'assigned')||!this.#fallbackPolicy(who,now)))return false;
      if(special)this.#db.prepare('UPDATE runtime_fallback_launches SET permit=1 WHERE successor=?').run(id);
      const admitted=this.#db.prepare(`UPDATE runtime_handoff_launch_claims SET admitted=1 WHERE successor_id=? AND claim_id=?
        AND admitted=0 AND ${spendAllowsStartSql(':tenant',':actor',':day')}`)
        .run({tenant:who.tenant,actor:who.actor,day:Math.floor(now/utcDayMs)},id,claimId).changes===1;
      if(special)this.#db.prepare("UPDATE runtime_fallback_launches SET permit=0,state=? WHERE successor=?").run(admitted?'spent':'assigned',id);
      return admitted;
    });
  }
  consumeFallbackPrompt(who:Principal,id:string,claimId:string){
    return this.#tx(()=>{
      const now=this.#now();
      if(!this.#fallback?.allowAssigned(who,id,now,'spent')||!this.#fallbackPolicy(who,now))return false;
      return this.#db.prepare(`UPDATE runtime_fallback_launches SET prompt_spent=1 WHERE successor=? AND prompt_spent=0 AND
        EXISTS(SELECT 1 FROM runtime_handoff_launch_claims c JOIN runtime_tasks t ON t.id=c.successor_id JOIN runtime_approvals a
          ON a.task_id=t.id AND a.action_digest=c.action_digest AND a.state='approved' AND a.expires_at>?
          WHERE c.successor_id=? AND c.claim_id=? AND c.admitted=1 AND t.state='submitting' AND t.cancel_pending=0)`)
        .run(id,now,id,claimId).changes===1;
    });
  }
  #fallbackPolicy(who:Principal,now:number){
    return !!this.#db.prepare(`SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM runtime_operator_controls
      WHERE tenant=:tenant AND actor=:actor AND pause_starts<>0) AND ${spendAllowsStartSql(':tenant',':actor',':day')}`)
      .get({tenant:who.tenant,actor:who.actor,day:Math.floor(now/utcDayMs)});
  }
  #tx<T>(work:()=>T){
    this.#db.exec('BEGIN IMMEDIATE');
    try{const out=work();this.#db.exec('COMMIT');return out;}
    catch(e){this.#db.exec('ROLLBACK');throw e;}
  }
  #now(){
    const now=this.#clock();
    if(!Number.isSafeInteger(now)||now<0||now>Number.MAX_SAFE_INTEGER-86_400_000)throw error();
    // A clock adjustment must not extend a deadline the ledger has already observed expire.
    const row=this.#db.prepare('UPDATE runtime_clock SET watermark=MAX(watermark,?) WHERE singleton=1 RETURNING watermark').get(now);
    if(!row)throw error();
    return Number(row.watermark);
  }
  webReceipt(who:Principal,messageId:string,driverId:string){
    const workspace=this.#prompts.host?.workspace;
    return this.#db.prepare(`SELECT id FROM runtime_tasks
      WHERE tenant=? AND actor=? AND channel='web' AND installation='runtime'
        AND thread='direct' AND message_id=? AND driver_id=?
        ${workspace?'AND EXISTS(SELECT 1 FROM runtime_session_nodes n WHERE n.task_id=runtime_tasks.id AND n.workspace=?)':''}`)
      .get(who.tenant,who.actor,messageId,driverId,...(workspace?[workspace]:[]))?.id as string|undefined;
  }
  get(who:Principal,id:string){
    const row=this.#db.prepare('SELECT '+phaseFields+' FROM runtime_tasks WHERE '+ownerFilter).get(...whoKey(who,id));
    if(!row)return undefined;
    const gate=this.#db.prepare("SELECT id,'start' AS action,action_digest AS actionDigest,expires_at AS expiresAt,state FROM runtime_approvals WHERE task_id=?").get(id);
    return {...row,approval:gate as unknown as Approval|undefined} as unknown as Task;
  }
  listMemoryRules(who:Principal,workspace:string){
    if((workspace!==ownerGlobalRuleScope&&!workspaceName.test(workspace)))throw error();
    return this.#db.prepare(`SELECT id,body FROM runtime_memories
      WHERE tenant=? AND actor=? AND workspace=? ORDER BY created_at,id LIMIT 4`)
      .all(who.tenant,who.actor,workspace) as unknown as Array<{id:string;body:string}>;
  }
  addMemoryRule(who:Principal,workspace:string,body:string):{id:string;body:string}|undefined{
    if((workspace!==ownerGlobalRuleScope&&!workspaceName.test(workspace))||typeof body!=='string'||body!==body.trim()||!body||
       Buffer.byteLength(body)>512||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(body))throw error();
    const id=randomUUID();
    const result=this.#db.prepare(`INSERT INTO runtime_memories(tenant,actor,workspace,id,body,created_at)
      SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM runtime_memories WHERE tenant=? AND actor=? AND workspace=?)<4
        AND NOT EXISTS(SELECT 1 FROM runtime_memories WHERE tenant=? AND actor=? AND workspace=? AND body=?)`)
      .run(who.tenant,who.actor,workspace,id,body,this.#clock(),who.tenant,who.actor,workspace,who.tenant,who.actor,workspace,body);
    return result.changes===1?{id,body}:undefined;
  }
  removeMemoryRule(who:Principal,workspace:string,id:string){
    if((workspace!==ownerGlobalRuleScope&&!workspaceName.test(workspace))||!runtimeUuid.test(id))throw error();
    return this.#db.prepare('DELETE FROM runtime_memories WHERE tenant=? AND actor=? AND workspace=? AND id=?')
      .run(who.tenant,who.actor,workspace,id).changes===1;
  }
  receive(who:Principal,event:Inbound,driverId:string,ttl=900_000,session:RootSpec={workspace:'default',mode:'direct'}){
    if(driverId===privateSlackRuleDriver||!Number.isSafeInteger(ttl)||ttl<1||ttl>86_400_000)throw error();
    if(!workspaceName.test(session.workspace)||!['direct','orchestrate'].includes(session.mode))throw error();
    return this.#tx(()=>this.#createTask(who,event,driverId,ttl,session));
  }
  #createTask(who:Principal,event:Inbound,driverId:string,ttl:number,session:SessionSpec,privateInput?:Readonly<{rawText:string;inputDigest:string;registration:string}>){
      const parent='parent' in session?session.parent:undefined;
      const workspace='parent' in session?session.parent.workspace:
        driverId==='local-acp'&&session.workspace==='default'&&this.#prompts.host?this.#prompts.host.workspace:session.workspace;
      const mode='parent' in session?'orchestrate':session.mode;
      const withMemories=!('parent' in session)&&session.applyMemories===true;
      if(Boolean(privateInput)!==(driverId===privateSlackRuleDriver))throw error();
      if(withMemories&&!privateInput&&(event.channel!=='web'||event.installation!=='runtime'||event.thread!=='direct'))throw error();
      const sealed='parent' in session?undefined:sealAcpSelection(session.acpSelection,driverId,event,mode);
      const binding=sealed?.json;
      const agentChoice='parent' in session?undefined:session.agentChoice;
      if(agentChoice&&(!directLocalAcp(driverId,event)||mode!=='direct'||sealed&&sealed.revision!==agentChoice.revision))throw error();
      const target=agentChoice&&this.#prompts.profile(agentChoice);
      const memoryInput=privateInput?.inputDigest??(withMemories?hash(['memory-input',workspace,event.text]):null);
      const old=this.#db.prepare(`SELECT id,actor,text,driver_id AS driverId FROM runtime_tasks
        WHERE tenant=? AND channel=? AND installation=? AND thread=? AND message_id=?`)
        .get(who.tenant,event.channel,event.installation,event.thread,event.messageId);
      // An idempotency key cannot be reused to change the owner, text, or driver.
      if(old){
        const node=this.sessionNode(who,String(old.id));
        const saved=this.#db.prepare('SELECT input_digest FROM runtime_memory_submission WHERE task_id=?').get(old.id as string);
        const sameInput=saved?saved.input_digest===memoryInput:memoryInput===null&&old.text===event.text;
        if(old.actor!==who.actor||!sameInput||old.driverId!==driverId||
          (node?(node.workspace!==workspace||node.mode!==mode||node.parentId!==(parent?.id??null)):
            (parent||workspace!=='default'||mode!=='direct')))throw error();
        const task=this.get(who,String(old.id))!;
        const chosen=this.agentTarget(who,task.id);
        if(chosen?.id!==agentChoice?.id||chosen?.revision!==agentChoice?.revision||
          JSON.stringify(this.#selectedClaim(who,task)?.selection)!==binding)throw error();
        if(privateInput&&!this.#privateSlackView(who,task))throw error();
        return {task,duplicate:true};
      }
      const id=randomUUID(),holdId=randomUUID();
      // Snapshot owner-authored preferences in the same transaction as the durable receipt.
      const text=withMemories?checkedInitialPrompt(event.text,
        this.listMemoryRules(who,ownerGlobalRuleScope),this.listMemoryRules(who,workspace)):event.text;
      this.#db.prepare(`INSERT INTO runtime_tasks
        (id,tenant,actor,channel,installation,thread,message_id,text,driver_id,state)
        VALUES(?,?,?,?,?,?,?,?,?,'queued')`).run(id,who.tenant,who.actor,event.channel,event.installation,event.thread,
          event.messageId,text,driverId);
      if(!('parent' in session)&&session.feishuRegistration){
        if(event.channel!=='feishu'||!/^[0-9a-f]{64}$/.test(session.feishuRegistration))throw error();
        this.#db.prepare('INSERT INTO runtime_feishu_review_bindings VALUES(?,?)').run(id,session.feishuRegistration);
      }
      if(memoryInput){
        this.#db.prepare('INSERT INTO runtime_memory_submission VALUES(?,?)').run(id,memoryInput);
        const h=this.#ruleHost,empty=!privateInput&&text===event.text;
        const pinned=!empty&&h?.tenant===who.tenant&&h.actor===who.actor&&h.workspace===workspace&&(driverId==='local-acp'||Boolean(privateInput));
        // No rules indeed existed, or record the enrollment at creation. Never infer a historical pin on replay.
        if(empty||pinned)this.#db.prepare('INSERT INTO runtime_rule_enrollments(task_id,empty_snapshot,workspace,revision) VALUES(?,?,?,?)')
          .run(id,Number(empty),pinned?workspace:null,pinned?target?.revision??h.configurationRevision:null);
      }
      if(privateInput)this.#db.prepare('INSERT INTO runtime_private_slack_rules(task_id,raw_text,registration,input_digest) VALUES(?,?,?,?)')
        .run(id,privateInput.rawText,privateInput.registration,privateInput.inputDigest);
      this.#db.prepare('INSERT INTO runtime_session_nodes VALUES(?,?,?,?,?,?)').run(id,parent?.rootId??id,parent?.id??null,workspace,mode,parent?parent.depth+1:0);
      if(!('parent' in session)&&this.#prompts.host&&directLocalAcp(driverId,event)&&session.webBodyLength)
        indexWebSubject(this.#db,id,text,event.text,session.webBodyLength);
      const now=this.#now();
      if(driverId==='local-acp'&&(!binding||agentChoice))this.#prompts.seal(who,id,workspace,agentChoice);
      const digest=binding?explicitStartDigest(who,id,text,workspace,holdId,now+ttl,binding):
        this.#ordinaryDigest(who,id,driverId,text,holdId,workspace,mode,parent?.id??null,now+ttl);
      if(sealed)this.#db.prepare('INSERT INTO runtime_acp_selections(task_id,revision,binding) VALUES(?,?,?)').run(id,sealed.revision,sealed.json);
      this.#db.prepare("INSERT INTO runtime_approvals VALUES(?,?,?,?,'pending')").run(holdId,id,digest,now+ttl);
      if(!('parent' in session)&&session.origin&&event.channel==='dingtalk')
        this.#db.prepare("INSERT INTO runtime_origin_inputs(event_key,binding,kind,thread,expires_at,state) VALUES(?,?,'task','',0,'task')")
          .run(originInputKey(who.tenant,event),session.origin.binding);
      if(!('parent' in session)&&session.origin)
        this.#db.prepare('INSERT INTO runtime_origin_routes(task_id,binding,seal,audience,mode,created_at) VALUES(?,?,?,?,?,?)')
          .run(...originValues(session.origin,who,event,driverId,workspace,id,holdId,digest,now));
      if(!('parent' in session)&&session.intakeNotice)
        this.#db.prepare("INSERT INTO runtime_intake_receipts VALUES(?,?,?,'pending')").run(id,session.intakeNotice,now+intakeReceiptTtl);
      return {task:this.get(who,id)!,duplicate:false};
  }
  #ordinaryDigest(who:Principal,id:string,driver:string,text:string,gate:string,workspace:string,mode:string,parent:string|null,deadline:number){
    const fields:unknown[]=['start',who.tenant,who.actor,id,driver,text,gate,workspace,mode,parent];
    const pin=this.#db.prepare('SELECT revision FROM runtime_rule_enrollments WHERE task_id=? AND empty_snapshot=0').get(id);
    if(pin)fields.push('physical-rules/v1',pin.revision);
    const registration=this.#prompts.get(id);
    if(registration){
      if(registration.agentId)fields.push('named-agent/v1',registration.agentId,registration.label);
      const origin=this.#db.prepare('SELECT channel,installation,thread,message_id FROM runtime_tasks WHERE id=?').get(id);
      if(!origin||!deadline||workspace!==registration.workspace)throw error();
      fields.push('registered-prompt/v1',registration.configurationRevision,deadline,origin.channel,origin.installation,origin.thread,origin.message_id);
    }
    if(driver===privateSlackRuleDriver){
      const original=this.#db.prepare('SELECT registration,input_digest FROM runtime_private_slack_rules WHERE task_id=?').get(id);
      if(!original||!pin||!deadline)throw error();
      fields.push('signed-slack-review/v1',original.registration,original.input_digest,deadline);
    }
    return hash(fields);
  }
  #privateSlackView(who:Principal,task:Task){
    const h=this.#slackRules,gate=task.approval;
    if(!h||!gate||who.actor!==h.slot.actor||who.tenant!==h.slot.tenant||task.driverId!==privateSlackRuleDriver||task.channel!=='slack')return;
    const row=this.#db.prepare(`SELECT p.raw_text,p.registration,p.input_digest,n.workspace,t.message_id
      FROM runtime_private_slack_rules p JOIN runtime_tasks t ON t.id=p.task_id JOIN runtime_rule_enrollments r ON r.task_id=p.task_id
      JOIN runtime_memory_submission m ON m.task_id=p.task_id AND m.input_digest=p.input_digest
      JOIN runtime_session_nodes n ON n.task_id=p.task_id AND n.root_id=p.task_id AND n.parent_id IS NULL AND n.mode='direct'
      WHERE p.task_id=? AND p.registration=? AND r.empty_snapshot=0 AND r.workspace=n.workspace AND n.workspace=? AND r.revision=?`)
      .get(task.id,h.registration,h.slot.workspace,h.slot.configurationRevision);
    if(typeof row?.raw_text!=='string')return;
    const proof=restorePrivateSlackSource(h.slot,who,{installation:task.installation,thread:task.thread,messageId:String(row.message_id)},row.raw_text);
    if(!proof||proof.inputDigest!==row.input_digest||gate.actionDigest!==this.#ordinaryDigest(who,task.id,task.driverId,task.text,gate.id,h.slot.workspace,'direct',null,gate.expiresAt))return;
    // Expose only the short receipt from a confirmed terminal transition, never the provider stream or tool arguments.
    const summary=(task.state==='succeeded'||task.state==='failed')&&task.externalId&&
      typeof task.summary==='string'&&task.summary&&Buffer.byteLength(task.summary)<=512?task.summary:undefined;
    return {id:task.id,state:task.state,approvalState:gate.state,rawText:row.raw_text,prompt:task.text,workspace:h.slot.workspace,...(summary?{summary}:{}),
      approvalId:gate.id,actionDigest:gate.actionDigest,expiresAt:gate.expiresAt,canApprove:gate.state==='pending'&&task.state==='queued'&&
        !task.cancelPending&&gate.expiresAt>this.#now()&&h.current()};
  }
  /** The special driver is not accepted by ordinary receive/approval/claim routes, even on the same database. */
  openPrivateSlackRules(){
    const h=this.#slackRules;if(!h)return;
    const matches=(who:Principal)=>who.tenant===h.slot.tenant&&who.actor===h.slot.actor;
    return Object.freeze({
      receive:(who:Principal,r:SlackPrivateRuleRoot)=>this.#tx(()=>{
        if(!matches(who)||!h.current())throw error();
        const source=privateSlackSource(h.slot,who,r);
        return this.#createTask(who,{channel:'slack',installation:r.installation,thread:r.thread,messageId:r.messageId,text:r.instruction},
          privateSlackRuleDriver,900_000,{workspace:h.slot.workspace,mode:'direct',applyMemories:true},{...source,rawText:r.rawText}).task.id;
      }),
      list:(who:Principal)=>matches(who)?this.#db.prepare(`SELECT t.id,t.state,a.state AS approvalState FROM runtime_tasks t
        JOIN runtime_approvals a ON a.task_id=t.id JOIN runtime_session_nodes n ON n.task_id=t.id
        JOIN runtime_private_slack_rules p ON p.task_id=t.id WHERE t.tenant=? AND t.actor=? AND t.driver_id=? AND n.workspace=?
        ORDER BY (t.state='queued' AND a.state='pending') DESC,a.expires_at DESC,t.id LIMIT 50`)
        .all(who.tenant,who.actor,privateSlackRuleDriver,h.slot.workspace):[],
      review:(who:Principal,id:string)=>{const t=this.get(who,id);return t?this.#privateSlackView(who,t):undefined;},
      decide:(who:Principal,id:string,d:ApprovalDecision)=>this.#decideApproval(who,id,d,undefined,true),
      begin:(who:Principal,id:string,actual:AcpEnrollment)=>this.#begin(who,id,undefined,actual,true)===true,
      consume:(who:Principal,id:string,gate:string,digest:string,actual:AcpEnrollment)=>this.#consumeRulePrompt(who,id,gate,digest,actual,true),
    });
  }
  #selectedClaim(who:Principal,task:Task){
    const row=this.#db.prepare('SELECT revision,binding FROM runtime_acp_selections WHERE task_id=?').get(task.id);
    if(!row&&!directLocalAcp(task.driverId,task))return;
    const node=this.sessionNode(who,task.id);
    if(row){
      if(!node||node.mode!=='direct'||node.parentId!==null)throw error();
      return readSelectedClaim(who,task,node.workspace,row.binding,row.revision);
    }
    // A missing binding for an explicitly approved task must not become an approval for
    // the Agent default. Check the original digest for ordinary direct roots only.
    const gate=task.approval;
    if(gate&&node&&node.parentId===null&&node.mode==='direct'&&
      !this.#db.prepare('SELECT 1 FROM runtime_handoffs WHERE successor_id=?').get(task.id)&&
      gate.actionDigest!==this.#ordinaryDigest(who,task.id,task.driverId,task.text,gate.id,node.workspace,node.mode,null,gate.expiresAt))throw error();
  }
  acpSelectionForReview(who:Principal,id:string){
    const task=this.get(who,id);
    return task?this.#selectedClaim(who,task)?.selection:undefined;
  }
  sessionNode(who:Principal,id:string){
    const row=this.#db.prepare(`SELECT t.id,t.tenant,t.actor AS owner,
      (t.state='running' AND t.cancel_pending=0 AND NOT EXISTS(
        SELECT 1 FROM runtime_final_receipts f WHERE f.task_id=t.id AND f.external_id=t.external_id)) AS active,n.root_id AS rootId,
      n.parent_id AS parentId,n.workspace,n.mode,n.depth
      FROM runtime_tasks t JOIN runtime_session_nodes n ON t.id=n.task_id
      WHERE t.tenant=? AND t.actor=? AND t.id=?`).get(...whoKey(who,id));
    return row?{...row,active:row.active===1} as unknown as SessionNode:undefined;
  }
  /** A single read snapshot for a caller, up to eight selected descendants and
   * their parents. Depth two is the policy limit. Never load prompts or output. */
  sessionSnapshot(who:Principal,source:string,ids:readonly string[]=[]){
    if(ids.length>8)throw error();
    const keys=[source,...ids];
    const rows=this.#db.prepare(`WITH desired(id) AS (VALUES ${keys.map(()=>'(?)').join(',')})
      SELECT t.id,t.tenant,t.actor AS owner,t.state,t.cancel_pending AS cancelled,
        n.root_id AS rootId,n.parent_id AS parentId,n.workspace,n.mode,n.depth,
        EXISTS(SELECT 1 FROM runtime_final_receipts f WHERE f.task_id=t.id AND f.external_id=t.external_id) AS ending
      FROM runtime_tasks t JOIN runtime_session_nodes n ON t.id=n.task_id
      WHERE t.tenant=? AND t.actor=? AND t.id IN
        (SELECT id FROM desired UNION SELECT parent_id FROM runtime_session_nodes WHERE task_id IN (SELECT id FROM desired))`)
      .all(...keys,who.tenant,who.actor) as unknown as Array<Omit<SessionNode,'active'>&{state:RunState;cancelled:number;ending:number}>;
    return new Map(rows.map(row=>[row.id,{...row,active:row.state==='running'&&!row.cancelled&&!row.ending}]));
  }
  inbox(who:Principal,driverId:string,sources:RuntimeExternalSources={},handoffOnly=false){
    return workRows(this.#db,who,driverId,sources,handoffOnly,this.#prompts.host?.workspace);
  }
  desktopActivity(who:Principal,workspace:string,driverId:string){
    return workRows(this.#db,who,driverId,{},false,workspace,true);
  }
  sessionTree(who:Principal,id:string){
    const root=this.sessionNode(who,id);
    if(!root)return undefined;
    return this.#db.prepare(`WITH RECURSIVE branch(id,remaining) AS (
      SELECT ?,2
      UNION ALL
      SELECT n.task_id,b.remaining-1 FROM branch b JOIN runtime_session_nodes n ON n.parent_id=b.id
        JOIN runtime_tasks child ON child.id=n.task_id
        WHERE b.remaining>0 AND n.root_id=? AND n.workspace=? AND child.tenant=? AND child.actor=?
    ) SELECT b.id,n.parent_id AS parentId,n.depth,n.mode,t.state,u.used AS contextUsed,u.size AS contextSize,
      CASE WHEN start.at IS NULL THEN NULL
           WHEN finish.at IS NOT NULL THEN MAX(0,finish.at-start.at)
           WHEN t.state IN ('running','cancel_requested') THEN MAX(0,CAST(unixepoch('subsec')*1000 AS INTEGER)-start.at)
           ELSE NULL END AS elapsedMs
      FROM branch b JOIN runtime_session_nodes n ON b.id=n.task_id JOIN runtime_tasks t ON b.id=t.id
      LEFT JOIN runtime_context_usage u ON u.task_id=t.id AND u.external_id=t.external_id
      LEFT JOIN runtime_timeline start ON start.task_id=t.id AND start.kind='task' AND start.state='running'
      LEFT JOIN runtime_timeline finish ON finish.task_id=t.id AND finish.kind='task'
        AND finish.state=t.state AND finish.state IN ('succeeded','failed','cancelled')
      WHERE t.tenant=? AND t.actor=? ORDER BY n.depth,b.id LIMIT 73`)
      .all(root.rootId,root.rootId,root.workspace,who.tenant,who.actor,who.tenant,who.actor) as unknown as
      Array<{id:string;parentId:string|null;depth:number;mode:SessionNode['mode'];state:RunState;elapsedMs:number|null;contextUsed:number|null;contextSize:number|null}>;
  }
  plan(who:Principal,id:string):PlanDraft|undefined{
    const task=this.get(who,id);
    if(!task)return undefined;
    const row=this.#db.prepare('SELECT revision,digest,steps,state FROM runtime_plan_drafts WHERE task_id=?').get(id);
    if(!row||typeof row.steps!=='string'||typeof row.digest!=='string'||
      (row.state!=='pending'&&row.state!=='confirmed'))return undefined;
    const revision=Number(row.revision);
    if(!Number.isSafeInteger(revision)||revision<1||revision>128)throw error();
    return {taskId:id,revision,digest:row.digest,state:row.state,steps:planSteps(JSON.parse(row.steps))};
  }
  savePlan(who:Principal,id:string,revision:number,input:readonly PlanStep[]){
    const steps=planSteps(input);
    return this.#tx(()=>{
      const task=this.get(who,id),node=this.sessionNode(who,id);
      if(task?.state!=='queued'||task.cancelPending!==0||node?.mode!=='orchestrate'||node.depth!==0)return undefined;
      const before=this.plan(who,id);
      if((before?.revision??0)!==revision||before?.state==='confirmed'||revision>=128)throw error();
      const next=revision+1,digest=hash(['plan',who.tenant,who.actor,id,node.workspace,next,steps]);
      this.#db.prepare(`INSERT INTO runtime_plan_drafts VALUES(?,?,?,?,'pending')
        ON CONFLICT(task_id) DO UPDATE SET revision=excluded.revision,digest=excluded.digest,steps=excluded.steps`)
        .run(id,next,digest,JSON.stringify(steps));
      return this.plan(who,id);
    });
  }
  confirmPlan(who:Principal,id:string,revision:number,digest:string){
    return this.#tx(()=>{
      const task=this.get(who,id),parent=this.sessionNode(who,id),plan=this.plan(who,id);
      if(!task||!parent||!plan||parent.mode!=='orchestrate'||parent.depth!==0)return undefined;
      if(plan.revision!==revision||plan.digest!==digest)throw error();
      if(plan.state==='confirmed')return plan;
      if(task.state!=='queued'||task.cancelPending!==0||!plan.steps.some(step=>step.enabled))throw error();
      // Confirming a plan commits only its selected children; each launch still has its own approval.
      for(const step of plan.steps)if(step.enabled){
        this.#createTask(who,{channel:'web',installation:'runtime',thread:id,messageId:step.id,text:step.text},
          task.driverId,900_000,{parent});
      }
      this.#db.prepare("UPDATE runtime_plan_drafts SET state='confirmed' WHERE task_id=?").run(id);
      return this.plan(who,id);
    });
  }
  /** Optional owner assessment of an already confirmed plan, not a scheduling signal.
   * No provider, source launch claim or target approval can be obtained from this table. */
  planScopeAssessment(who:Principal,id:string,workspace:string){
    const task=this.get(who,id),node=this.sessionNode(who,id),plan=this.plan(who,id);
    if(!task||task.driverId!=='local-acp'||task.channel!=='web'||task.thread!=='direct'||task.installation!=='runtime'||
      !node||node.rootId!==id||node.parentId!==null||node.workspace!==workspace||node.mode!=='orchestrate'||
      !plan||plan.state!=='confirmed'||!plan.steps.some(s=>s.enabled)||
      plan.digest!==hash(['plan',who.tenant,who.actor,id,workspace,plan.revision,plan.steps]))return;
    const recorded=!!this.#db.prepare(`SELECT 1 FROM runtime_plan_scope_reviews
      WHERE task_id=? AND tenant=? AND actor=? AND workspace=? AND revision=? AND plan_digest=?`)
      .get(id,who.tenant,who.actor,workspace,plan.revision,plan.digest);
    // Don't reopen a settled/cancelled plan to create a new annotation.
    const live=task.cancelPending===0&&['queued','running'].includes(task.state)&&
      (task.state==='queued'?task.approval?.state==='pending'&&task.approval.expiresAt>Math.max(this.#clock(),
        Number(this.#db.prepare('SELECT watermark FROM runtime_clock WHERE singleton=1').get()?.watermark)):
        !!task.externalId&&task.approval?.state==='approved');
    return recorded||live?{state:recorded?'recorded' as const:'available' as const,revision:plan.revision,digest:plan.digest}:undefined;
  }
  hasSettledScopeEvidence(who:Principal,id:string,workspace:string,sourceRevision:string){
    const plan=this.plan(who,id);
    if(!plan||plan.state!=='confirmed'||plan.digest!==hash(['plan',who.tenant,who.actor,id,workspace,plan.revision,plan.steps]))return false;
    return planScopeEvidence(this.#db,who,id,workspace,sourceRevision,plan,this.#clock(),
      (taskId,text,gate,parent,digest,expiresAt)=>digest===this.#ordinaryDigest(who,taskId,'local-acp',text,gate,workspace,'orchestrate',parent,expiresAt));
  }
  recordPlanScopeAssessment(who:Principal,id:string,workspace:string,revision:number,digest:string){
    return this.#tx(()=>{
      this.#now();
      const item=this.planScopeAssessment(who,id,workspace);
      if(!item||item.revision!==revision||item.digest!==digest)return;
      if(item.state==='recorded')return item;
      this.#db.prepare('INSERT INTO runtime_plan_scope_reviews(task_id,tenant,actor,workspace,revision,plan_digest) VALUES(?,?,?,?,?,?)')
        .run(id,who.tenant,who.actor,workspace,revision,digest);
      return {...item,state:'recorded' as const};
    });
  }
  spawnSession(who:Principal,parentId:string,requestId:string,prompt:string){
    if(!runtimeUuid.test(requestId)||typeof prompt!=='string'||!prompt.trim()||Buffer.byteLength(prompt)>12_000)throw error();
    return this.#tx(()=>{
      const parent=this.sessionNode(who,parentId),task=this.get(who,parentId);
      if(!task||!parent||!permitsSessionTool(parent,{tool:'session_spawn',parentId},id=>this.sessionNode(who,id)))return undefined;
      // Record child scope and its own approval atomically; a parent approval cannot launch a child.
      const children=Number(this.#db.prepare('SELECT COUNT(*) AS amount FROM runtime_session_nodes WHERE parent_id=?').get(parentId)?.amount);
      const old=this.#db.prepare("SELECT 1 FROM runtime_tasks WHERE tenant=? AND actor=? AND channel='web' AND installation='runtime' AND thread=? AND message_id=?")
        .get(who.tenant,who.actor,parentId,requestId);
      if(!old&&children>=8)return undefined;
      return this.#createTask(who,{channel:'web',installation:'runtime',thread:parentId,messageId:requestId,text:prompt},
        task.driverId,900_000,{parent});
    });
  }
  /** Explicit local composition only; constructing the ordinary ledger creates no consent table. */
  openFallbackLaunches(current:FallbackRegistrationCheck){
    if(this.#fallback)throw error();
    const store=this.#fallback=sqliteFallbackLaunches(this.#db,current);
    const pending=(who:Principal,id:string)=>{
      const s=store.source(who,id);
      if(!s||s.cancelled!==0||s.state!=='queued'||s.approvalState!=='pending'||s.expiresAt<=this.#clock()||
        this.privateRulePin(who,id)===null||this.#db.prepare('SELECT 1 FROM runtime_handoffs WHERE source_id=?').get(id))return;
      return s;
    };
    return {pending,receipt:store.receipt,
      approve:async(who:Principal,recipe:RateLimitFallbackIntentV1,hash:string,review:(now:number)=>boolean)=>{
        const p=await prepareRateLimitFallbackIntent(recipe),i=p.intent;
        if(fallbackLaunchDigest(p.digest)!==hash||who.actor!==i.owner||who.tenant!==i.tenant)throw error();
        const result=this.#decideApproval(who,i.sourceTaskId,{approvalId:i.sourceApprovalId,actionDigest:i.sourceActionDigest,decision:'approve'},
          (fresh,now)=>{
            if(!fresh){if(store.receipt(who,i.sourceTaskId)?.digest!==hash)throw error();return;}
            const s=pending(who,i.sourceTaskId);
            if(!s||s.workspace!==i.workspace||s.expiresAt!==i.expiresAt||now>=i.expiresAt||
              !store.current(who,i)||!review(now))throw error();
            store.record(who,i,hash,now);
          });
        return result?store.receipt(who,i.sourceTaskId):undefined;
      },
      armed:async(who:Principal,id:string)=>{
        const r=store.one(who,id,'primary_id');
        if(!r||r.state!=='armed')return;
        const p=await prepareRateLimitFallbackIntent(store.intent(r));
        return fallbackLaunchDigest(p.digest)===r.digest?p:undefined;
      },
      revoke:(who:Principal,id:string,hash:string)=>this.#tx(()=>{
        const r=store.one(who,id,'primary_id');
        if(!r||r.digest!==hash)return;
        if(r.state==='spent')return 'too-late' as const;
        this.#db.prepare("UPDATE runtime_fallback_launches SET state='revoked' WHERE primary_id=? AND state IN ('armed','assigned')").run(id);
        // A not-yet-spawned successor must not stay as an approved ordinary task.
        if(r.successor)this.#db.prepare("UPDATE runtime_tasks SET state='cancelled',cancel_pending=1 WHERE id=? AND state IN ('queued','submitting') AND external_id IS NULL").run(r.successor);
        return store.receipt(who,id);
      })
    };
  }
  openFallbackConsentRecords(){
    const store=sqliteFallbackConsentRecords(this.#db);
    return Object.freeze({
      pending:(who:Principal,id:string)=>{
        const s=store.source(who,id);
        if(!s||s.state!=='queued'||s.approvalState!=='pending'||s.cancelled!==0||
          s.expiresAt<=this.#clock()||this.privateRulePin(who,id)===null)return;
        const t=this.get(who,id);
        if(!t||this.#selectedClaim(who,t))return;
        return s;
      },
      receipt:store.receipt,
      approve:async(who:Principal,recipe:RateLimitFallbackIntentV1,digest:string,current:(ledgerNow:number)=>boolean)=>{
        const prepared=await prepareRateLimitFallbackIntent(recipe),i=prepared.intent;
        if(prepared.digest!==digest||who.tenant!==i.tenant||who.actor!==i.owner)throw error();
        const original=this.#decideApproval(who,i.sourceTaskId,{approvalId:i.sourceApprovalId,actionDigest:i.sourceActionDigest,decision:'approve'},
          (fresh,now)=>{
            if(!fresh){
              // A normal approval cannot be enlarged by a later replay. Revoked never re-arms.
              if(store.receipt(who,i.sourceTaskId)?.digest!==digest)throw error();
              return;
            }
            const s=store.source(who,i.sourceTaskId);
            if(!s||s.cancelled!==0||s.workspace!==i.workspace||s.expiresAt!==i.expiresAt||
              now>=i.expiresAt||s.approvalState!=='pending'||s.state!=='queued'||current(now)!==true)throw error();
            store.record(who,i,digest,now);
          });
        return original?store.receipt(who,i.sourceTaskId):undefined;
      },
      revoke:(who:Principal,id:string,digest:string)=>this.#tx(()=>{
        const record=store.receipt(who,id);
        if(!record||record.digest!==digest)return;
        store.revoke(who,id,digest);return store.receipt(who,id);
      })
    });
  }
  decideApproval(who:Principal,id:string,decision:ApprovalDecision&{confirmAccess?:'full'}){
    return this.#decideApproval(who,id,decision);
  }
  #decideApproval(who:Principal,id:string,decision:ApprovalDecision&{confirmAccess?:'full'},record?:(fresh:boolean,now:number)=>void,special=false){
    let changed=false;
    const result=this.#tx(()=>{
      const task=this.get(who,id);
      if(!task)return undefined;
      const gate=task.approval;
      if(!gate||gate.id!==decision.approvalId||gate.actionDigest!==decision.actionDigest||
        !['approve','reject'].includes(decision.decision))throw error();
      if(special!==(task.driverId===privateSlackRuleDriver))throw error();
      if(special){const view=this.#privateSlackView(who,task);
        if(!view||decision.decision==='approve'&&gate.state==='pending'&&!view.canApprove)throw error();}
      const target=decision.decision==='approve'?'approved':'rejected';
      if(gate.state==='pending'&&target==='approved'&&this.privateRulePin(who,id)===null)throw error();
      if(target==='approved'){
        const selected=this.#selectedClaim(who,task);
        if((selected?.selection.permission==='full')!==(decision.confirmAccess==='full'))throw error();
        // A separate owner-only ledger may acknowledge the exact signed digest,
        // but cannot claim a launch. A configured runtime must also match its pin.
        if(this.#prompts.host&&gate.state==='pending'&&this.registrationUnavailable(who,id))throw error();
        if(this.#prompts.host&&gate.state==='pending'&&selected){
          const p=this.#prompts.get(id);
          if((p?.configurationRevision??this.#prompts.host.configurationRevision)!==selected.selection.configurationRevision)throw error();
        }
      }
      if(gate.state===target){if(record)record(false,this.#now());return task;}
      if(gate.state!=='pending'||task.state!=='queued')throw error();
      const now=this.#now();
      if(gate.expiresAt<=now)throw error();
      record?.(true,now);
      if(special)this.#db.prepare('UPDATE runtime_private_slack_rules SET decision_permit=1 WHERE task_id=?').run(id);
      const updated=this.#db.prepare("UPDATE runtime_approvals SET state=? WHERE task_id=? AND state='pending'").run(target,id);
      if(special)this.#db.prepare('UPDATE runtime_private_slack_rules SET decision_permit=0 WHERE task_id=?').run(id);
      if((record||special)&&updated.changes!==1)throw error();
      if(target==='rejected'){
        this.#db.prepare("UPDATE runtime_tasks SET state='cancelled' WHERE "+ownerFilter).run(...whoKey(who,id));
        this.#cancelDescendants(who,id);
      }
      changed=target==='approved';
      return this.get(who,id);
    });
    if(changed)try{this.#wake?.();}catch{/* Same SQL ledger is still scanned. */}
    return result;
  }
  expireApproval(who:Principal,id:string){
    return this.#tx(()=>{
      const row=this.get(who,id);
      if(row?.state!=='queued'||!row.approval||!['pending','approved'].includes(row.approval.state)||
        row.approval.expiresAt>this.#now())return false;
      this.#db.prepare("UPDATE runtime_approvals SET state='expired' WHERE task_id=?").run(id);
      this.#db.prepare("UPDATE runtime_tasks SET state='cancelled' WHERE "+ownerFilter).run(...whoKey(who,id));
      this.#cancelDescendants(who,id);
      return true;
    });
  }
  /** null means scoped/historical but no usable pin; undefined means no private rules. */
  privateRulePin(who:Principal,id:string):AcpEnrollment|null|undefined{
    const row=this.#db.prepare(`SELECT p.empty_snapshot AS empty,p.workspace,p.revision
      FROM runtime_memory_submission m JOIN runtime_tasks t ON t.id=m.task_id
      LEFT JOIN runtime_rule_enrollments p ON p.task_id=m.task_id WHERE t.tenant=? AND t.actor=? AND t.id=?`).get(...whoKey(who,id));
    if(!row||row.empty===1)return;
    const h=this.#ruleHost;
    if(!h||h.tenant!==who.tenant||h.actor!==who.actor||h.workspace!==row.workspace)return null;
    if(h.configurationRevision===row.revision)return {workspace:h.workspace,configurationRevision:h.configurationRevision};
    const p=this.#prompts.get(id);
    return p?.agentId&&p.configurationRevision===row.revision&&this.#prompts.matches(who,p)?
      {workspace:h.workspace,configurationRevision:p.configurationRevision}:null;
  }
  /** Never infer a new default when a historical named agent is missing. */
  agentTarget(who:Principal,id:string){
    const pin=this.#prompts.get(id);
    if(!pin?.agentId||!pin.label||!this.sessionNode(who,id))return;
    return Object.freeze({id:pin.agentId,label:pin.label,revision:pin.configurationRevision});
  }
  registrationUnavailable(who:Principal,id:string){
    const p=this.#prompts.get(id);
    const host=this.#prompts.host;
    const valid=()=>host?.registered?.()??host?.current()??false;
    if(p)return !this.#prompts.matches(who,p)||!valid();
    // A migration must not bind a historical approval to whichever agent happens to be installed today.
    if(this.#prompts.host){
      const selected=this.#db.prepare(`SELECT s.revision FROM runtime_acp_selections s JOIN runtime_tasks t ON t.id=s.task_id
        WHERE t.tenant=? AND t.actor=? AND t.id=?`).get(...whoKey(who,id));
      if(selected)return selected.revision!==this.#prompts.host.configurationRevision||!valid();
    }
    return !!this.#prompts.host&&Boolean(this.#db.prepare(`SELECT 1 FROM runtime_tasks t WHERE t.tenant=? AND t.actor=?
      AND t.id=? AND t.driver_id='local-acp' AND NOT EXISTS(SELECT 1 FROM runtime_acp_selections s WHERE s.task_id=t.id)
      AND NOT EXISTS(SELECT 1 FROM runtime_handoffs h WHERE h.successor_id=t.id)`).get(...whoKey(who,id)));
  }
  /** Consume both the rule snapshot and the physical registration in one transaction. */
  consumeLocalPrompt(who:Principal,id:string,gate:string,digest:string,actual:AcpEnrollment){
    return this.#tx(()=>{
      const task=this.get(who,id),node=this.sessionNode(who,id),pin=this.#prompts.get(id);
      const host=this.#prompts.host,approval=task?.approval;
      if(!host||!task||!node||!approval||!pin||task.driverId!=='local-acp'||node.workspace!==pin.workspace||
        !this.#prompts.matches(who,pin,actual)||this.#selectedClaim(who,task))return false;
      const now=this.#now();
      const parentLive=!node.parentId||this.sessionNode(who,node.parentId)?.active===true;
      const approvedDigest=this.#ordinaryDigest(who,id,task.driverId,task.text,gate,node.workspace,node.mode,node.parentId,approval.expiresAt);
      const ready=host.current()&&Boolean(this.#db.prepare(`SELECT 1 WHERE ${spendAllowsStartSql('?','?','?')}`)
        .get(who.tenant,who.actor,Math.floor(now/utcDayMs)));
      const allowed=permitsFirstPrompt({expected:{...host,configurationRevision:pin.configurationRevision},actual:{...who,...actual},now,state:task.state,
        cancelled:task.cancelPending!==0,attached:task.externalId!==null,parentLive,approved:approval.state==='approved',
        approvalMatches:approval.id===gate&&approval.actionDigest===digest&&digest===approvedDigest,promptSpent:pin.spent!==0,
        ready,expiresAt:approval.expiresAt});
      const rule=this.privateRulePin(who,id);
      if(!allowed||rule===null||rule&&(rule.configurationRevision!==actual.configurationRevision||rule.workspace!==actual.workspace))return false;
      if(rule&&this.#db.prepare('UPDATE runtime_rule_enrollments SET prompt_spent=1 WHERE task_id=? AND prompt_spent=0').run(id).changes!==1)return false;
      if(!this.#prompts.spend(id))throw error();
      return true;
    });
  }
  refuseLocalPrompt(who:Principal,id:string,gate:string,digest:string,reason?:AcpRefusal){
    return this.#tx(()=>{
      if(!this.#prompts.refuse(who,id,gate,digest,reason))return false;
      this.#cancelDescendants(who,id);
      return true;
    });
  }
  beginForEnrollment(who:Principal,id:string,actual:AcpEnrollment){
    return this.#begin(who,id,undefined,actual)===true;
  }
  consumeRulePrompt(who:Principal,id:string,approvalId:string,digest:string,actual:AcpEnrollment){
    return this.#consumeRulePrompt(who,id,approvalId,digest,actual,false);
  }
  #consumeRulePrompt(who:Principal,id:string,approvalId:string,digest:string,actual:AcpEnrollment,special:boolean){
    return this.#tx(()=>{
      const t=this.get(who,id);if(!t||special!==(t.driverId===privateSlackRuleDriver))return false;
      if(special&&(!this.#privateSlackView(who,t)||!this.#slackRules?.current()))return false;
      const pin=this.privateRulePin(who,id);
      if(!pin||pin.workspace!==actual.workspace||pin.configurationRevision!==actual.configurationRevision)return false;
      return this.#db.prepare(`UPDATE runtime_rule_enrollments SET prompt_spent=1 WHERE task_id=? AND prompt_spent=0 AND EXISTS(
        SELECT 1 FROM runtime_tasks t JOIN runtime_approvals a ON a.task_id=t.id WHERE t.id=? AND t.tenant=? AND t.actor=?
        AND t.state='submitting' AND t.cancel_pending=0 AND t.external_id IS NULL AND a.id=? AND a.action_digest=?
        AND a.state='approved' AND a.expires_at>?)`).run(id,id,who.tenant,who.actor,approvalId,digest,this.#now()).changes===1;
    });
  }
  begin(who:Principal,id:string){
    return this.#begin(who,id)===true;
  }
  beginSelectedAcp(who:Principal,id:string,enrollment:AcpEnrollment){
    if(!enrollment)return;
    const result=this.#begin(who,id,enrollment,enrollment);
    return typeof result==='object'?result:undefined;
  }
  #begin(who:Principal,id:string,enrollment?:AcpEnrollment,actual?:AcpEnrollment,special=false){
    return this.#tx(()=>{
      const now=this.#now(),task=this.get(who,id);
      if(task?.state!=='queued'||task.cancelPending!==0||task.approval?.state!=='approved'||special!==(task.driverId===privateSlackRuleDriver))return false;
      // A recorded approval is not enough if it expires before the worker claims the task.
      if(task.approval.expiresAt<=now){
        this.#db.prepare("UPDATE runtime_approvals SET state='expired' WHERE task_id=?").run(id);
        this.#db.prepare("UPDATE runtime_tasks SET state='cancelled' WHERE "+ownerFilter).run(...whoKey(who,id));
        this.#cancelDescendants(who,id);
        return false;
      }
      if(special&&(!this.#privateSlackView(who,task)||!this.#slackRules?.current()))return false;
      const node=this.sessionNode(who,id);
      if(node?.parentId&&!this.sessionNode(who,node.parentId)?.active)return false;
      if(this.plan(who,id)?.state==='pending')return false;
      // This queue can store successors, but the current worker cannot enforce a pinned handoff grant.
      if(this.#db.prepare('SELECT 1 FROM runtime_handoffs WHERE successor_id=?').get(id))return false;
      const claim=this.#selectedClaim(who,task);
      if(enrollment?(!claim||claim.selection.configurationRevision!==enrollment.configurationRevision||
        node?.workspace!==enrollment.workspace):Boolean(claim))return false;
      const pin=this.privateRulePin(who,id);
      if(pin===null||pin&&(actual?.workspace!==pin.workspace||actual.configurationRevision!==pin.configurationRevision))return false;
      if(special&&!pin)return false;
      const local=this.#prompts.get(id);
      if(local?(!actual||!this.#prompts.matches(who,local,actual)||local.spent!==0||!this.#prompts.host!.current()):
        this.registrationUnavailable(who,id))return false;
      if(local)this.#prompts.allowClaim(id,true);
      if(special)this.#db.prepare('UPDATE runtime_private_slack_rules SET start_permit=1 WHERE task_id=?').run(id);
      if(pin)this.#db.prepare('UPDATE runtime_rule_enrollments SET permit=1 WHERE task_id=?').run(id);
      const changed=this.#db.prepare(`UPDATE runtime_tasks SET state='submitting' WHERE ${ownerFilter}
        AND ${spendAllowsStartSql('runtime_tasks.tenant','runtime_tasks.actor','?')}
        AND ${handoffWorkspaceFreeSql('runtime_',true)}`)
        .run(...whoKey(who,id),Math.floor(now/utcDayMs)).changes===1;
      if(special)this.#db.prepare('UPDATE runtime_private_slack_rules SET start_permit=0 WHERE task_id=?').run(id);
      if(pin)this.#db.prepare('UPDATE runtime_rule_enrollments SET permit=0 WHERE task_id=?').run(id);
      if(local)this.#prompts.allowClaim(id,false);
      if(!changed||!claim)return changed;
      const claimId=randomUUID();
      if(this.#db.prepare('UPDATE runtime_acp_selections SET claim_id=? WHERE task_id=? AND claim_id IS NULL')
        .run(claimId,id).changes!==1)throw error();
      return Object.freeze({...claim,claimId});
    });
  }
  attach(who:Principal,id:string,externalId:string){
    this.#attach(who,id,externalId,null);
  }
  attachHandoff(who:Principal,id:string,claimId:string,externalId:string){
    return outputId.test(externalId)&&this.#attach(who,id,externalId,claimId);
  }
  failUnsentAcpLogin(who:Principal,id:string,approvalId:string,digest:string,claimId:string|null){
    return this.#tx(()=>{
      if(this.#prompts.get(id)?.spent)return false;
      return this.#db.prepare(unsentAcpLoginSql('runtime_')).run({tenant:who.tenant,actor:who.actor,id,
        gate:approvalId,digest,claim:claimId,summary:acpLoginRequiredSummary}).changes===1;
    });
  }
  failUnsentSelectedAcp(who:Principal,id:string,claimId:string){
    return this.#db.prepare(`UPDATE runtime_tasks SET state=CASE WHEN cancel_pending=1 THEN 'cancelled' ELSE 'failed' END,
      summary='未发送任务提示：启动授权或已选设置未确认，请重新提交。' WHERE ${ownerFilter} AND state='submitting' AND external_id IS NULL
      AND EXISTS(SELECT 1 FROM runtime_acp_selections s WHERE s.task_id=runtime_tasks.id AND s.claim_id=?)
      AND NOT EXISTS(SELECT 1 FROM runtime_acp_prompt_permits p WHERE p.task_id=runtime_tasks.id)`).run(...whoKey(who,id),claimId).changes===1;
  }
  // Preflight before spawning; the final call consumes the ticket before the first ACP prompt.
  selectedAcpAdmission(who:Principal,id:string,claimId:string,enrollment:AcpEnrollment,consumePrompt:boolean){
    return this.#tx(()=>{
      const now=this.#now(),task=this.get(who,id),node=this.sessionNode(who,id);
      if(!task||task.state!=='submitting'||task.cancelPending!==0||task.externalId!==null||
        task.approval?.state!=='approved'||task.approval.expiresAt<=now||node?.workspace!==enrollment.workspace)return false;
      const pin=this.#selectedClaim(who,task);
      if(!pin||pin.selection.configurationRevision!==enrollment.configurationRevision)return false;
      const local=this.#prompts.get(id),rule=this.privateRulePin(who,id);
      if(local&&(!this.#prompts.matches(who,local,enrollment)||local.spent!==0)||rule===null||
        rule&&(rule.workspace!==enrollment.workspace||rule.configurationRevision!==enrollment.configurationRevision)||
        this.#prompts.host&&(!this.#prompts.host.current()||this.registrationUnavailable(who,id)))return false;
      const ready=this.#db.prepare(`SELECT 1 FROM runtime_acp_selections s WHERE s.task_id=? AND s.claim_id=?
        AND NOT EXISTS(SELECT 1 FROM runtime_acp_prompt_permits p WHERE p.task_id=s.task_id)
        AND ${spendAllowsStartSql(':tenant',':actor',':day')}`).get({tenant:who.tenant,actor:who.actor,day:Math.floor(now/utcDayMs)},id,claimId);
      if(!ready)return false;
      if(consumePrompt){
        // The model, optional private rule and named profile form one permit.
        if(rule&&this.#db.prepare('UPDATE runtime_rule_enrollments SET prompt_spent=1 WHERE task_id=? AND prompt_spent=0').run(id).changes!==1)return false;
        if(local&&!this.#prompts.spend(id))throw error();
        this.#db.prepare('INSERT INTO runtime_acp_prompt_permits VALUES(?,?)').run(id,claimId);
      }
      return true;
    });
  }
  attachSelectedAcp(who:Principal,id:string,claimId:string,externalId:string){
    return typeof claimId==='string'&&runtimeUuid.test(claimId)&&outputId.test(externalId)&&this.#attach(who,id,externalId,null,claimId);
  }
  #attach(who:Principal,id:string,externalId:string,claimId:string|null,selectedId:string|null=null){
    const attach=()=>this.#db.prepare(`UPDATE runtime_tasks SET external_id=?,retry_at=0,
      state=CASE WHEN cancel_pending=1 THEN 'cancel_requested' ELSE 'running' END
      WHERE ${ownerFilter} AND state='submitting' AND external_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM runtime_local_prompts p WHERE p.task_id=runtime_tasks.id AND p.spent<>1)
      AND NOT EXISTS(SELECT 1 FROM runtime_handoff_launch_claims h WHERE h.successor_id=runtime_tasks.id
        AND (? IS NULL OR h.claim_id<>? OR h.admitted=0))
      AND (? IS NULL OR EXISTS(SELECT 1 FROM runtime_handoff_launch_claims h WHERE h.successor_id=runtime_tasks.id))
      AND ((? IS NULL AND NOT EXISTS(SELECT 1 FROM runtime_acp_selections s WHERE s.task_id=runtime_tasks.id)) OR
        EXISTS(SELECT 1 FROM runtime_acp_prompt_permits p WHERE p.task_id=runtime_tasks.id AND p.claim_id=?))
      `).run(externalId,...whoKey(who,id),claimId,claimId,claimId,selectedId,selectedId).changes===1;
    if(!this.#localFinals)return attach();
    // An exceptionally fast peer can finish before the caller has persisted
    // its run ID. Match that exact handle inside the attachment transaction.
    let channel:string|undefined;
    const attached=this.#tx(()=>{
      if(!attach())return false;
      channel=this.#applyReceipt(who,id);
      return true;
    });
    if(channel)this.#notifyFinal(id,channel);
    return attached;
  }
  recordTool(who:Principal,id:string,externalId:string,event:RuntimeToolActivity){
    if(!outputId.test(externalId)||!validRuntimeToolActivity(event))return false;
    return this.#tx(()=>{
      const task=this.get(who,id);
      if(!task||!((task.state==='submitting'&&task.externalId===null)||
        (['running','cancel_requested'].includes(task.state)&&task.externalId===externalId)))return false;
      const count=Number(this.#db.prepare('SELECT COUNT(*) AS n FROM runtime_tool_activity WHERE task_id=?').get(id)?.n);
      if(count>=64)return false;
      return this.#db.prepare('INSERT OR IGNORE INTO runtime_tool_activity VALUES(?,?,?,?,?)')
        .run(id,externalId,event.key,event.kind,event.status).changes===1;
    });
  }
  toolSummary(who:Principal,id:string){
    return this.#db.prepare(`SELECT a.kind,a.status,COUNT(*) AS count FROM runtime_tool_activity a
      JOIN runtime_tasks t ON t.id=a.task_id AND t.external_id=a.external_id
      WHERE t.tenant=? AND t.actor=? AND t.id=? GROUP BY a.kind,a.status ORDER BY a.kind,a.status`)
      .all(...whoKey(who,id)) as unknown as RuntimeToolSummary[];
  }
  recordUsage(who:Principal,id:string,externalId:string,event:RuntimeUsage){
    if(!outputId.test(externalId)||!validRuntimeUsage(event))return false;
    return this.#tx(()=>{
      const task=this.get(who,id);
      if(!task||!((task.state==='submitting'&&task.externalId===null)||
        (['running','cancel_requested'].includes(task.state)&&task.externalId===externalId)))return false;
      // Preserve bounded observations received before attach; only the attached handle is displayed.
      const existing=this.#db.prepare('SELECT 1 FROM runtime_context_usage WHERE task_id=? AND external_id=?').get(id,externalId);
      const n=Number(this.#db.prepare('SELECT COUNT(*) AS n FROM runtime_context_usage WHERE task_id=?').get(id)?.n);
      if(!existing&&n>=4)return false;
      this.#db.prepare(`INSERT INTO runtime_context_usage VALUES(?,?,?,?) ON CONFLICT(task_id,external_id)
        DO UPDATE SET used=excluded.used,size=excluded.size`).run(id,externalId,event.used,event.size);
      if(validReportedMicros(event.usdMicros)){
        const amount=Number(this.#db.prepare(`SELECT COALESCE(SUM(usd_delta),0) AS amount FROM runtime_reported_spend
          WHERE task_id=? AND external_id=?`).get(id,externalId)?.amount);
        // Repeats and lower cumulative observations never inflate totals or erase prior reports.
        if(validSpentSum(amount)&&event.usdMicros>=amount){
          const day=Math.floor(this.#now()/utcDayMs);
          this.#db.prepare(`INSERT INTO runtime_reported_spend VALUES(?,?,?,?) ON CONFLICT(task_id,external_id,day)
            DO UPDATE SET usd_delta=usd_delta+excluded.usd_delta`).run(id,externalId,day,event.usdMicros-amount);
        }
      }
      return true;
    });
  }
  reportedSpend(who:Principal){
    return this.#tx(()=>{
      const day=Math.floor(this.#now()/utcDayMs);
      const row=this.#db.prepare(`SELECT SUM(s.usd_delta) AS amount FROM runtime_reported_spend s
        JOIN runtime_tasks t ON t.id=s.task_id AND t.external_id=s.external_id
        WHERE t.tenant=? AND t.actor=? AND s.day=?`).get(who.tenant,who.actor,day);
      return {dayUtc:new Date(day*utcDayMs).toISOString().slice(0,10),usdMicros:validSpentSum(row?.amount)?row.amount:null};
    });
  }
  appendOutput(who:Principal,id:string,externalId:string,messageId:string,text:string){
    if(!outputId.test(externalId)||!outputId.test(messageId)||typeof text!=='string')return false;
    const size=Buffer.byteLength(text);
    if(size===0)return false;
    return this.#tx(()=>{
      const task=this.get(who,id);
      // A first chunk can beat the start receipt. It stays hidden until the exact run is attached.
      if(!task||!((task.state==='submitting'&&task.externalId===null)||
        (['running','cancel_requested'].includes(task.state)&&task.externalId===externalId)))return false;
      if(this.#db.prepare('SELECT 1 FROM runtime_incomplete_output WHERE task_id=? AND external_id=?').get(id,externalId))return false;
      const previous=this.#db.prepare(`SELECT COALESCE(MAX(seq),0) AS cursor,
        COALESCE(SUM(size),0) AS bytes FROM runtime_output WHERE task_id=?`).get(id);
      const seq=Number(previous?.cursor)+1;
      if(!Number.isSafeInteger(seq)||seq>outputFrames||Number(previous?.bytes)+size>outputBytes||
        !text.isWellFormed()||text.includes('\0')){
        this.#db.prepare(`INSERT OR IGNORE INTO runtime_incomplete_output SELECT ?,?
          WHERE (SELECT COUNT(*) FROM runtime_incomplete_output WHERE task_id=?)<4`).run(id,externalId,id);
        return false;
      }
      this.#db.prepare('INSERT INTO runtime_output VALUES(?,?,?,?,?,?)').run(id,seq,externalId,messageId,text,size);
      return true;
    });
  }
  markOutputIncomplete(who:Principal,id:string,externalId:string){
    if(!outputId.test(externalId))return false;
    return this.#db.prepare(`INSERT OR IGNORE INTO runtime_incomplete_output
      SELECT t.id,? FROM runtime_tasks t WHERE t.tenant=? AND t.actor=? AND t.id=?
      AND ((t.state='submitting' AND t.external_id IS NULL) OR (t.state IN ('running','cancel_requested') AND t.external_id=?))
      AND (SELECT COUNT(*) FROM runtime_incomplete_output WHERE task_id=t.id)<4`)
      .run(externalId,...whoKey(who,id),externalId).changes===1;
  }
  outputIncomplete(who:Principal,id:string){
    return Boolean(this.#db.prepare(`SELECT 1 FROM runtime_tasks t JOIN runtime_incomplete_output f
      ON f.task_id=t.id AND f.external_id=t.external_id WHERE t.tenant=? AND t.actor=? AND t.id=?`).get(...whoKey(who,id)));
  }
  readOutput(who:Principal,id:string,after:number){
    if(!Number.isSafeInteger(after)||after<0||after>outputFrames)throw error();
    return this.#db.prepare(`SELECT o.seq,o.message_id AS messageId,o.body AS text
      FROM runtime_tasks t JOIN runtime_output o ON o.task_id=t.id AND o.external_id=t.external_id
      WHERE t.tenant=? AND t.actor=? AND t.id=? AND o.seq>? ORDER BY o.seq LIMIT ${outputRetention.pageSize}`)
      .all(...whoKey(who,id),after) as unknown as Array<{seq:number;messageId:string;text:string}>;
  }
  recordFinal(who:Principal,id:string,externalId:string,value:Exclude<RemoteStatus,{state:'running'}>){
    const parsed=RemoteStatus.safeParse(value);
    if(!outputId.test(externalId)||!parsed.success||parsed.data.state==='running')return false;
    const status=parsed.data,normalized=JSON.stringify(status);
    let channel:string|undefined;
    const accepted=this.#tx(()=>{
      const task=this.get(who,id);
      if(!task||!((task.state==='submitting'&&task.externalId===null)||
        (['running','cancel_requested'].includes(task.state)&&task.externalId===externalId))||
        (parsed.data.state==='cancelled'&&task.cancelPending!==1))return false;
      const old=this.#db.prepare('SELECT status FROM runtime_final_receipts WHERE task_id=? AND external_id=?').get(id,externalId);
      if(old)return old.status===normalized;
      this.#db.prepare('INSERT INTO runtime_final_receipts VALUES(?,?,?)').run(id,externalId,normalized);
      // Losing authority cannot wait for a later poll to project the receipt.
      if(task.externalId===externalId){
        // The local driver already holds verified terminal evidence. Commit
        // it and the matching attached task together, before waking readers.
        if(this.#localFinals){
          this.#finish(who,id,externalId,status);
          channel=task.channel;
        }else this.#cancelDescendants(who,id);
      }
      return true;
    });
    if(channel)this.#notifyFinal(id,channel);
    return accepted;
  }
  #notifyFinal(id:string,channel:string){
    try{this.#localFinals?.(id,channel);}catch{/* Hints never change a committed receipt. */}
  }
  // A read-only scheduling hint. Positive final receipts and stops still
  // require the ordinary, transactional owner and handle checks.
  localObservation(who:Principal,id:string){
    return this.#db.prepare(`SELECT t.state,t.cancel_pending AS cancelPending,t.external_id AS externalId,
      EXISTS(SELECT 1 FROM runtime_final_receipts r WHERE r.task_id=t.id AND r.external_id=t.external_id) AS hasFinal
      FROM runtime_tasks t WHERE t.tenant=? AND t.actor=? AND t.id=?`).get(...whoKey(who,id)) as
      {state:RunState;cancelPending:number;externalId:string|null;hasFinal:number}|undefined;
  }
  applyFinal(who:Principal,id:string){
    const channel=this.#tx(()=>this.#applyReceipt(who,id));
    if(channel)this.#notifyFinal(id,channel);
    return Boolean(channel);
  }
  #applyReceipt(who:Principal,id:string){
    const match=this.#db.prepare(`SELECT t.channel,t.external_id,t.cancel_pending,f.status
      FROM runtime_tasks t JOIN runtime_final_receipts f ON f.task_id=t.id AND f.external_id=t.external_id
      WHERE t.tenant=? AND t.actor=? AND t.id=? AND t.state IN ('running','cancel_requested')`)
      .get(...whoKey(who,id)) as {channel:string;external_id:string;cancel_pending:number;status:string}|undefined;
    if(!match)return;
    // Never infer a result from idle, timeout or a missing receipt.
    const status=RemoteStatus.parse(JSON.parse(match.status));
    if(status.state==='running'||(status.state==='cancelled'&&match.cancel_pending!==1))throw error();
    this.#finish(who,id,match.external_id,status);
    return match.channel;
  }
  due(driverId:string,limit=16,acceptsNewRun=true,enrollment?:AcpEnrollment){
    return this.nextBatch(driverId,limit,acceptsNewRun,enrollment).map(({id,tenant,actor,starts})=>({id,tenant,actor,starts}));
  }
  nextBatch(driverId:string,limit=16,acceptsNewRun=true,enrollment?:AcpEnrollment){
    if(!Number.isSafeInteger(limit)||limit<1||limit>64)throw error();
    const now=this.#now();
    const special=driverId===privateSlackRuleDriver;
    if(special&&!this.#slackRules)return [];
    // Seek each hot lane independently. LIMIT follows all eligibility checks.
    // Re-read authoritative rows even when an index entry is present.
    type Job=Principal&{id:string;starts:number};
    const host=this.#prompts.host;
    const base=`CROSS JOIN runtime_tasks t ON t.id=w.task_id AND t.driver_id=w.driver_id AND t.tenant=w.tenant AND t.actor=w.actor
      CROSS JOIN runtime_approvals a ON a.task_id=t.id
      WHERE w.driver_id=? ${special?'AND EXISTS(SELECT 1 FROM runtime_private_slack_rules p WHERE p.task_id=t.id AND p.registration=?)':''}`;
    const params=[driverId,...(special?[this.#slackRules!.registration]:[])];
    const after=this.#pollAfter.get(driverId);
    const poll=(side:'>'|'<='|undefined,take:number)=>this.#db.prepare(`SELECT t.id,t.tenant,t.actor,0 AS starts,w.retry_at AS retry
      FROM runtime_work_index w INDEXED BY runtime_work_control
      ${base} AND w.lane=0 AND w.retry_at<=? AND t.retry_at=w.retry_at
      ${side?`AND (w.retry_at,w.task_id)${side}(?,?)`:''}
      AND t.state IN ('submitting','running','cancel_requested') AND ${notUnattachedHandoffSql('runtime_','t')}
      AND ${noUnattachedAcpSelectionSql('runtime_','t')} ORDER BY w.retry_at,w.task_id LIMIT ?`)
      .all(...params,now,...(after?[after.retry,after.id]:[]),take) as unknown as (Job&{retry:number})[];
    const live=poll(after?'>':undefined,limit);
    if(after&&live.length<limit)live.push(...poll('<=',limit-live.length));
    const queued=(index:'expiry'|'due'|'registration')=>`FROM runtime_work_index w INDEXED BY runtime_work_${index} ${base} AND w.lane IN (1,2)
      AND t.state='queued' AND a.expires_at=w.expires_at`;
    const expired=this.#db.prepare(`SELECT t.id,t.tenant,t.actor,0 AS starts ${queued('expiry')}
      AND a.state IN ('pending','approved') AND w.expires_at<=? ORDER BY w.expires_at,w.task_id LIMIT ?`)
      .all(...params,now,limit) as unknown as Job[];
    const batch=(ready:Job[])=>{
      const jobs=scheduleBatch<Job>(limit,live,expired,ready);
      const last=live.findLast(job=>jobs.includes(job));
      if(last&&(live.length===limit||last!==live.at(-1)))this.#pollAfter.set(driverId,{retry:last.retry,id:last.id});
      else this.#pollAfter.delete(driverId);
      // Expiry is independent of launch capacity, registration health and driver availability.
      return jobs.map(job=>({id:job.id,tenant:job.tenant,actor:job.actor,starts:job.starts,expire:expired.includes(job)}));
    };
    if(!acceptsNewRun)return batch([]);
    const registered=host&&driverId==='local-acp'?host:undefined;
    if(registered&&!this.#db.prepare(`SELECT 1 WHERE ${spendAllowsStartSql('?','?','?')}`)
      .get(registered.tenant,registered.actor,Math.floor(now/utcDayMs)))return batch([]);
    const registration=host?`AND (t.driver_id<>'local-acp' OR EXISTS(SELECT 1 FROM runtime_acp_selections s WHERE s.task_id=t.id)
      OR (t.tenant=? AND t.actor=? AND EXISTS(SELECT 1 FROM runtime_local_prompts p
        WHERE p.task_id=t.id AND p.workspace=? AND p.revision=? AND p.spent=0)))`:
      `AND NOT EXISTS(SELECT 1 FROM runtime_local_prompts p WHERE p.task_id=t.id)`;
    const profiles=registered?.profiles.length?this.#prompts.availableRevisions():[];
    const alternative=profiles.length?` OR (t.driver_id='local-acp' AND t.tenant=? AND t.actor=? AND
      EXISTS(SELECT 1 FROM runtime_local_prompts z JOIN runtime_agent_targets b ON b.task_id=z.task_id
        WHERE z.task_id=t.id AND z.workspace=? AND z.spent=0 AND z.revision IN (SELECT value FROM json_each(?))
        AND NOT EXISTS(SELECT 1 FROM runtime_acp_selections sel WHERE sel.task_id=t.id AND sel.revision<>z.revision)
        AND (NOT EXISTS(SELECT 1 FROM runtime_memory_submission m WHERE m.task_id=t.id) OR
          EXISTS(SELECT 1 FROM runtime_rule_enrollments r WHERE r.task_id=t.id AND
            (r.empty_snapshot=1 OR (?=1 AND r.revision=z.revision AND r.workspace=z.workspace))))))`:'';
    // One ordered seek per current registration (at most eight), with an explicit
    // recheck of every admission condition. Do not scan or sort stale registrations.
    const find=this.#db.prepare(`SELECT t.id,t.tenant,t.actor,1 AS starts,w.expires_at AS deadline
      ${queued(registered?'registration':'due')}
      AND w.lane=2 ${registered?'AND w.revision=? AND w.tenant=? AND w.actor=?':''}
      AND w.expires_at>? AND a.state='approved' AND t.cancel_pending=0
      AND NOT EXISTS(SELECT 1 FROM runtime_plan_drafts p WHERE p.task_id=t.id AND p.state='pending')
      AND NOT EXISTS(SELECT 1 FROM runtime_session_nodes n WHERE n.task_id=t.id AND n.parent_id IS NOT NULL AND NOT EXISTS(
        SELECT 1 FROM runtime_tasks parent WHERE parent.id=n.parent_id AND parent.tenant=t.tenant AND parent.actor=t.actor
          AND parent.state='running' AND parent.cancel_pending=0 AND NOT EXISTS(
            SELECT 1 FROM runtime_final_receipts f WHERE f.task_id=parent.id AND f.external_id=parent.external_id)))
      AND ${spendAllowsStartSql('t.tenant','t.actor','?')}
      AND NOT EXISTS(SELECT 1 FROM runtime_handoffs h WHERE h.successor_id=t.id)
      AND ((${runnableAcpSelectionSql('runtime_')} AND ${runnableRulesSql} ${registration}
        AND NOT EXISTS(SELECT 1 FROM runtime_agent_targets b WHERE b.task_id=t.id)) ${alternative})
      AND ${handoffWorkspaceFreeSql('runtime_',true,'t')}
      ORDER BY w.expires_at,w.task_id LIMIT ?`);
    const query=(revision?:string)=>find.all(...params,...(registered?[revision!,registered.tenant,registered.actor]:[]),
        now,Math.floor(now/utcDayMs),enrollment?.configurationRevision??null,enrollment?.workspace??null,
        this.#ruleHost?.tenant??null,this.#ruleHost?.actor??null,this.#ruleHost?.workspace??null,this.#ruleHost?.configurationRevision??null,
        ...(host?[host.tenant,host.actor,host.workspace,host.configurationRevision]:[]),
        ...(host&&profiles.length?[host.tenant,host.actor,host.workspace,JSON.stringify(profiles),Number(!!this.#ruleHost)]:[]),limit) as unknown as (Job&{deadline:number})[];
    const ready=registered?[...new Set([registered.configurationRevision,...profiles])].flatMap(query)
      .sort((a,b)=>a.deadline-b.deadline||(a.id<b.id?-1:a.id===b.id?0:1)):query();
    return batch(ready);
  }
  claimRecoveryProbe(who:Principal,id:string){
    const now=this.#now();
    return this.#db.prepare(`UPDATE runtime_tasks SET retry_at=? WHERE ${ownerFilter} AND retry_at<=?
      AND state IN ('submitting','running','cancel_requested') AND ${notUnattachedHandoffSql('runtime_','runtime_tasks')} AND ${noUnattachedAcpSelectionSql('runtime_','runtime_tasks')}`).run(now+recoverMs,...whoKey(who,id),now).changes===1;
  }
  deferRecovery(who:Principal,id:string){
    this.#db.prepare('UPDATE runtime_tasks SET retry_at=? WHERE '+ownerFilter).run(this.#now()+recoverMs,...whoKey(who,id));
  }
  clearRecovery(who:Principal,id:string){
    this.#db.prepare('UPDATE runtime_tasks SET retry_at=0 WHERE '+ownerFilter).run(...whoKey(who,id));
  }
  finish(who:Principal,id:string,externalId:string,status:Exclude<RemoteStatus,{state:'running'}>){
    this.#tx(()=>this.#finish(who,id,externalId,status));
  }
  #finish(who:Principal,id:string,externalId:string,status:Exclude<RemoteStatus,{state:'running'}>){
    if(!['succeeded','failed','cancelled'].includes(status.state))throw error();
    const changed=this.#db.prepare(`UPDATE runtime_tasks SET state=?,summary=?,retry_at=0 WHERE ${ownerFilter}
      AND external_id=? AND state IN ('running','cancel_requested')`)
      .run(status.state,status.state==='cancelled'?null:status.summary,...whoKey(who,id),externalId).changes===1;
    if(changed)this.#cancelDescendants(who,id);
  }
  #cancelDescendants(who:Principal,id:string){
    // Descendants lose permission at the same committed transition as their parent; active
    // executions still require their own provider acknowledgement before becoming terminal.
    const children=this.#db.prepare(`WITH RECURSIVE descendants(id,depth) AS (
      SELECT n.task_id,1 FROM runtime_session_nodes n JOIN runtime_tasks t ON t.id=n.task_id
        WHERE n.parent_id=? AND t.tenant=? AND t.actor=?
      UNION ALL
      SELECT n.task_id,d.depth+1 FROM descendants d JOIN runtime_session_nodes n ON n.parent_id=d.id
        JOIN runtime_tasks t ON t.id=n.task_id WHERE d.depth<2 AND t.tenant=? AND t.actor=?
    ) SELECT id FROM descendants`).all(id,who.tenant,who.actor,who.tenant,who.actor);
    for(const child of children){
      const childId=String(child.id);
      this.#db.prepare(`UPDATE runtime_tasks SET cancel_pending=1,
        state=CASE state WHEN 'queued' THEN 'cancelled' WHEN 'running' THEN 'cancel_requested' ELSE state END
        WHERE ${ownerFilter} AND state IN ('queued','submitting','running')`).run(...whoKey(who,childId));
      this.#db.prepare("UPDATE runtime_approvals SET state='withdrawn' WHERE task_id=? AND state='pending'").run(childId);
    }
  }
  flagCancel(who:Principal,id:string,feishu?:Readonly<{installation:string;thread:string}>,handoff?:Readonly<{driverId:string;externalId:string;workspace:string}>){
    let changed=false;
    const result=this.#tx(()=>{
      const task=this.get(who,id);
      // Check immutable source inside the same transaction that applies the stop intent.
      if(feishu&&(task?.channel!=='feishu'||task.installation!==feishu.installation||task.thread!==feishu.thread))return undefined;
      // Stop-and-handoff may never stop a different attempt or a queued task.
      if(handoff&&(task?.driverId!==handoff.driverId||task.externalId!==handoff.externalId||
        task.state!=='running'||task.cancelPending!==0||task.approval?.state!=='approved'||
        this.sessionNode(who,id)?.workspace!==handoff.workspace))return undefined;
      if(!task||!['queued','submitting','running'].includes(task.state))return task;
      const beforeLaunch=task.state==='submitting'&&this.#db.prepare(
        'SELECT 1 FROM runtime_handoff_launch_claims WHERE successor_id=? AND admitted=0').get(id);
      const next:RunState=task.state==='queued'||beforeLaunch?'cancelled':task.state==='running'?'cancel_requested':'submitting';
      this.#db.prepare('UPDATE runtime_tasks SET cancel_pending=1,state=? WHERE '+ownerFilter).run(next,...whoKey(who,id));
      if(next==='cancelled')this.#db.prepare("UPDATE runtime_approvals SET state='withdrawn' WHERE task_id=? AND state='pending'").run(id);
      this.#cancelDescendants(who,id);
      changed=task.state==='running'||task.state==='submitting';
      return this.get(who,id);
    });
    if(changed)try{this.#wake?.();}catch{/* Same SQL ledger is still scanned. */}
    return result;
  }
}
