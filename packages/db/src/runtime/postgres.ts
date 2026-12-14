import type {pgImAssociationReview} from './im-association.ts';
import {pgPromptMigration,pgStartDigest,pgStartsAllowed,pgPrompt,pgHasRegistration,type PgPromptHost} from './postgres-prompts.ts';
import {matchesRegistration,permitsFirstPrompt,scheduleBatch} from '@rundo/core';
import {replyReviewMigration} from './reply-reviews.ts';
import {postgresActivityMigration,postgresInbox} from './postgres-activity.ts';
import {webSubjectRange} from './activity.ts';
import {postgresExtensionMigration} from './postgres-extensions.ts';
export {pgImAssociationReview,pgImReviewMigration} from './im-association.ts';
import {repeatedFailureSql,retryCandidatesSql,verifiedFailurePair} from './repeated-failure.ts';
import {acpRetryMigration,existingRetrySql,matchesRetryReview,replayRetry,retryWrites,type AcpRetryInspection,type AcpRetryReview} from './acp-retry.ts';
import {failedAttemptKey,failedAttemptSql,projectFailedAcpAttempt} from './failed-acp-attempt.ts';
import type {AcpSelectionV1} from '@rundo/protocol/acp-selection';
import {unsentAcpLoginSql,acpSelectionMigration,noUnattachedAcpSelectionSql,runnableAcpSelectionSql,directLocalAcp,sealAcpSelection,explicitStartDigest,readSelectedClaim,type AcpEnrollment} from './acp-selection.ts';
import {feishuReviewsMigration} from './feishu-followup-reviews.ts';
import {checkedInitialPrompt,ownerGlobalRuleScope,type HandoffPlan,type HandoffRetirement,type HandoffPort} from '@rundo/core';
import {postgresRuntimeMemoryMigration} from '../schema/memory-ddl.ts';
import {createHash,randomUUID} from 'node:crypto';
import type {ApprovalDecision,Inbound,Principal,RemoteStatus,RunState} from '@rundo/protocol';
import {acpLoginRequiredSummary,acpRefusalSummary,type AcpRefusal,outputRetention,RemoteStatus as ResultSchema} from '@rundo/protocol/execution';
import type {Approval,RuntimeExternalSources,Task} from './types.ts';
import {validReportedMicros,validSpentSum,validRuntimeSpendLimit,type RuntimeSpendLimit,validRuntimeToolActivity,validRuntimeUsage,type RuntimeToolActivity,type RuntimeToolSummary,type RuntimePreferences,type RuntimeUsage,type TimelineItem} from './ledger.ts';
import type {ExecutionRepository} from './execution-port.ts';
import {postgresHandoffMigration,acpRetirementMigration,validLocalAcpExit,recentRateLimitSql,type LocalAcpExitRecord,type RecordedAcpRetirement,handoffContext,handoffStartDigest,launchPinSql,approvedLaunchPin,approvedLaunchInput,confirmHandoffLaunch,dueHandoffStartsSql,expiredHandoffApprovalsSql,handoffInboxFilter,handoffLinkSql,handoffWorkspaceFreeSql,notUnattachedHandoffSql,type ObserveHandoffLaunch,type LaunchRow,resolveHandoffAdmission,validHandoffPlan,validHandoffRetirement,type HandoffAuthority} from './handoff.ts';
import {originMigration,originValues,originInputKey} from './origins.ts';
import type {OriginRoute} from '@rundo/core';
import {intakeReceiptsMigration,intakeReceiptTtl,type IntakeAvailability} from './intake-receipts.ts';

type Query={query<T=Record<string,unknown>>(sql:string,parameters?:unknown[]):Promise<{rows:T[]}>};
export type RuntimePostgres=Query&{transaction<T>(body:(tx:Query)=>Promise<T>):Promise<T>};
type Row=Omit<Task,'approval'>&{
  approvalId:string;actionDigest:string;expiresAt:string|number;approvalState:Approval['state'];
};
const taskColumns=`t.id,t.tenant,t.actor,t.channel,t.installation,t.thread,t.text,t.driver_id AS "driverId",t.state,
  t.external_id AS "externalId",t.cancel_pending::integer AS "cancelPending",t.summary,
  a.id AS "approvalId",a.action_digest AS "actionDigest",a.expires_at AS "expiresAt",a.state AS "approvalState"`;
function taskFrom(value:Row|undefined){
  if(!value)return undefined;
  const {approvalId,actionDigest,expiresAt,approvalState,...task}=value;
  const expires=Number(expiresAt);
  if(!Number.isSafeInteger(expires))throw invalid();
  return {...task,approval:{id:approvalId,action:'start',actionDigest,expiresAt:expires,state:approvalState}} satisfies Task;
}
function spendAllowsStartSql(tenant:string,actor:string,day:string){
  return `NOT EXISTS (SELECT 1 FROM rundo_runtime_spend_limits cap
    WHERE cap.tenant=${tenant} AND cap.actor=${actor} AND cap.limit_cents IS NOT NULL
    AND cap.limit_cents::bigint*10000 <= (SELECT SUM(s.usd_delta) FROM rundo_runtime_reported_spend s
      JOIN rundo_runtime_tasks billed ON billed.id=s.task_id AND billed.external_id=s.external_id
      WHERE billed.tenant=cap.tenant AND billed.actor=cap.actor AND s.day=${day}))`;
}
const invalid=()=>Error('PostgreSQL 任务状态未确认');
const scope='tenant=$1 AND actor=$2 AND id=$3';
const key=(who:Principal,id:string)=>[who.tenant,who.actor,id];
const delay=2000;
const externalKey=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const workspaceName=/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
type SignedRootRecorder=ReturnType<ReturnType<typeof pgImAssociationReview>['attach']>['recordFreshSignedRoot'];
type RuntimeRoot=Readonly<{origin?:OriginRoute;webBodyLength?:number;recordSignedRoot?:SignedRootRecorder;workspace:string;mode:'direct'|'orchestrate';applyMemories?:boolean;acpSelection?:AcpSelectionV1;feishuRegistration?:string;intakeNotice?:IntakeAvailability}>;
export const postgresRuntimeMigration=`
${postgresRuntimeMemoryMigration}
CREATE TABLE IF NOT EXISTS rundo_runtime_clock (
  singleton smallint PRIMARY KEY CHECK(singleton=1),watermark bigint NOT NULL CHECK(watermark>=0)
);
INSERT INTO rundo_runtime_clock VALUES(1,0) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS rundo_runtime_tasks (
  id text PRIMARY KEY,tenant text NOT NULL,actor text NOT NULL,
  channel text NOT NULL,installation text NOT NULL,thread text NOT NULL,message_id text NOT NULL,
  text text NOT NULL,driver_id text NOT NULL,
  state text NOT NULL CHECK(state IN ('queued','submitting','running','cancel_requested','succeeded','failed','cancelled')),
  external_id text,cancel_pending boolean NOT NULL DEFAULT false,summary text,retry_at bigint NOT NULL DEFAULT 0,
  UNIQUE(tenant,channel,installation,thread,message_id)
);
CREATE INDEX IF NOT EXISTS rundo_runtime_due ON rundo_runtime_tasks(driver_id,retry_at);
CREATE INDEX IF NOT EXISTS rundo_runtime_poll ON rundo_runtime_tasks(driver_id,retry_at,id)
  WHERE state IN ('submitting','running','cancel_requested');
CREATE INDEX IF NOT EXISTS rundo_runtime_queued ON rundo_runtime_tasks(driver_id,id) WHERE state='queued';
${intakeReceiptsMigration('rundo_runtime_')}
${acpSelectionMigration('rundo_runtime_')}
    ${acpRetryMigration('rundo_runtime_')}
    ${feishuReviewsMigration('rundo_runtime_')}
${postgresHandoffMigration}
${pgPromptMigration}
${replyReviewMigration('rundo_runtime_')}
${postgresExtensionMigration}
${acpRetirementMigration('rundo_runtime_')}
CREATE TABLE IF NOT EXISTS rundo_runtime_memory_submission(
  task_id text PRIMARY KEY REFERENCES rundo_runtime_tasks(id) ON DELETE CASCADE,input_digest text NOT NULL
);
CREATE TABLE IF NOT EXISTS rundo_runtime_output (
  task_id text NOT NULL REFERENCES rundo_runtime_tasks(id),seq integer NOT NULL,
  external_id text NOT NULL,message_id text NOT NULL,body text NOT NULL,size integer NOT NULL,
  PRIMARY KEY(task_id,seq)
);
CREATE TABLE IF NOT EXISTS rundo_runtime_final_receipts (
  task_id text PRIMARY KEY REFERENCES rundo_runtime_tasks(id) ON DELETE CASCADE,
  external_id text NOT NULL,status text NOT NULL
);
CREATE TABLE IF NOT EXISTS rundo_runtime_approvals (
  id text PRIMARY KEY,task_id text NOT NULL UNIQUE REFERENCES rundo_runtime_tasks(id),
  action_digest text NOT NULL,expires_at bigint NOT NULL,
  state text NOT NULL CHECK(state IN ('pending','approved','rejected','expired','withdrawn'))
);
${originMigration('rundo_runtime_')}
${postgresActivityMigration}
CREATE TABLE IF NOT EXISTS rundo_runtime_tool_activity (
  task_id text NOT NULL REFERENCES rundo_runtime_tasks(id) ON DELETE CASCADE,
  external_id text NOT NULL,tool_key text NOT NULL,kind text NOT NULL,status text NOT NULL,PRIMARY KEY(task_id,external_id,tool_key)
);
CREATE TABLE IF NOT EXISTS rundo_runtime_reported_spend (
  task_id text NOT NULL REFERENCES rundo_runtime_tasks(id) ON DELETE CASCADE,external_id text NOT NULL,
  day bigint NOT NULL,usd_delta bigint NOT NULL CHECK(usd_delta>=0),PRIMARY KEY(task_id,external_id,day)
);
CREATE TABLE IF NOT EXISTS rundo_runtime_context_usage (
  task_id text NOT NULL REFERENCES rundo_runtime_tasks(id) ON DELETE CASCADE,
  external_id text NOT NULL,used integer NOT NULL,size integer NOT NULL,PRIMARY KEY(task_id,external_id)
);
CREATE TABLE IF NOT EXISTS rundo_runtime_spend_limits(
  tenant text NOT NULL,actor text NOT NULL,revision integer NOT NULL CHECK(revision>0),
  limit_cents integer CHECK(limit_cents BETWEEN 1 AND 10000000),PRIMARY KEY(tenant,actor)
);
CREATE TABLE IF NOT EXISTS rundo_runtime_preferences (
  tenant text NOT NULL,actor text NOT NULL,revision integer NOT NULL CHECK(revision BETWEEN 1 AND 1000000),
  mode text NOT NULL CHECK(mode IN ('direct','orchestrate')),
  pane text NOT NULL CHECK(pane IN ('session','artifacts','browser')),PRIMARY KEY(tenant,actor)
);
CREATE TABLE IF NOT EXISTS rundo_runtime_timeline (
  task_id text NOT NULL REFERENCES rundo_runtime_tasks(id) ON DELETE CASCADE,
  seq integer NOT NULL,kind text NOT NULL,state text NOT NULL,at bigint NOT NULL,
  PRIMARY KEY(task_id,seq),UNIQUE(task_id,kind,state)
);
CREATE OR REPLACE FUNCTION rundo_runtime_note(p_task text,p_kind text,p_state text) RETURNS void
LANGUAGE sql AS $timeline$
  INSERT INTO rundo_runtime_timeline(task_id,seq,kind,state,at)
  SELECT p_task,COALESCE(MAX(seq),0)+1,p_kind,p_state,(extract(epoch FROM clock_timestamp())*1000)::bigint
    FROM rundo_runtime_timeline WHERE task_id=p_task
  ON CONFLICT(task_id,kind,state) DO NOTHING
$timeline$;
CREATE OR REPLACE FUNCTION rundo_runtime_task_timeline() RETURNS trigger LANGUAGE plpgsql AS $timeline$
BEGIN
  IF TG_OP='INSERT' THEN
    PERFORM rundo_runtime_note(NEW.id,'task',NEW.state);
  ELSE
    IF NEW.cancel_pending AND NOT OLD.cancel_pending THEN
      PERFORM rundo_runtime_note(NEW.id,'cancel','requested');
      PERFORM pg_notify('rundo_runtime_'||current_schema(),'');
    END IF;
    IF NEW.state<>OLD.state THEN
      PERFORM rundo_runtime_note(NEW.id,'task',NEW.state);
    END IF;
    IF NEW.external_id IS NOT NULL AND NEW.external_id IS DISTINCT FROM OLD.external_id AND EXISTS(
      SELECT 1 FROM rundo_runtime_output WHERE task_id=NEW.id AND external_id=NEW.external_id
    ) THEN
      PERFORM rundo_runtime_note(NEW.id,'output','attached');
    END IF;
  END IF;
  RETURN NEW;
END
$timeline$;
CREATE OR REPLACE FUNCTION rundo_runtime_approval_timeline() RETURNS trigger LANGUAGE plpgsql AS $timeline$
BEGIN
  IF TG_OP='INSERT' OR NEW.state<>OLD.state THEN
    PERFORM rundo_runtime_note(NEW.task_id,'approval',NEW.state);
    IF NEW.state='approved' THEN
      -- A wake hint is never an execution receipt or a carrier of tenant data.
      PERFORM pg_notify('rundo_runtime_'||current_schema(),'');
    END IF;
  END IF;
  RETURN NEW;
END
$timeline$;
CREATE OR REPLACE FUNCTION rundo_runtime_output_timeline() RETURNS trigger LANGUAGE plpgsql AS $timeline$
BEGIN
  IF EXISTS(SELECT 1 FROM rundo_runtime_tasks WHERE id=NEW.task_id AND external_id=NEW.external_id) THEN
    PERFORM rundo_runtime_note(NEW.task_id,'output','attached');
  END IF;
  RETURN NEW;
END
$timeline$;
DROP TRIGGER IF EXISTS rundo_runtime_task_timeline ON rundo_runtime_tasks;
CREATE TRIGGER rundo_runtime_task_timeline AFTER INSERT OR UPDATE OF state,cancel_pending,external_id ON rundo_runtime_tasks
  FOR EACH ROW EXECUTE FUNCTION rundo_runtime_task_timeline();
DROP TRIGGER IF EXISTS rundo_runtime_approval_timeline ON rundo_runtime_approvals;
CREATE TRIGGER rundo_runtime_approval_timeline AFTER INSERT OR UPDATE OF state ON rundo_runtime_approvals
  FOR EACH ROW EXECUTE FUNCTION rundo_runtime_approval_timeline();
DROP TRIGGER IF EXISTS rundo_runtime_output_timeline ON rundo_runtime_output;
CREATE TRIGGER rundo_runtime_output_timeline AFTER INSERT ON rundo_runtime_output
  FOR EACH ROW EXECUTE FUNCTION rundo_runtime_output_timeline();

`;

/** Isolated production repository. It does not create or read any preview tables. */
export class PostgresRuntimeRepository implements ExecutionRepository{
  readonly #db:RuntimePostgres;
  readonly #clock:()=>number;
  readonly #wake?:()=>void;
  readonly #host?:PgPromptHost;
  // One worker normally polls one driver. The cursor is a fairness hint, never an ownership claim.
  #cursor?:{scope:string;retry:number|string;id:string};
  constructor(db:RuntimePostgres,clock=Date.now,wake?:()=>void,host?:PgPromptHost){
    if(host&&(!host.tenant||!host.actor||!workspaceName.test(host.workspace)||!/^[a-f0-9]{64}$/.test(host.configurationRevision)))
      throw invalid();
    this.#db=db;this.#clock=clock;this.#wake=wake;
    this.#host=host&&Object.freeze({...host});
  }
  async spendLimit(who:Principal,db:Query=this.#db):Promise<RuntimeSpendLimit>{
    const {rows}=await db.query<RuntimeSpendLimit>(`SELECT revision,limit_cents AS "limitCents"
      FROM rundo_runtime_spend_limits WHERE tenant=$1 AND actor=$2`,[who.tenant,who.actor]);
    return rows[0]??{revision:0,limitCents:null};
  }
  async saveSpendLimit(who:Principal,input:RuntimeSpendLimit):Promise<RuntimeSpendLimit|undefined>{
    if(!validRuntimeSpendLimit(input))throw invalid();
    return this.#db.transaction(async tx=>{
      // Serialize changes with usage observation and task admission. No read-modify-write race across workers.
      await this.#now(tx);
      const before=await this.spendLimit(who,tx);
      if(before.revision!==input.revision)return;
      if(before.limitCents===input.limitCents)return before;
      if(input.revision>=1_000_000)throw invalid();
      const {rows}=await tx.query<RuntimeSpendLimit>(`INSERT INTO rundo_runtime_spend_limits VALUES($1,$2,$3,$4)
        ON CONFLICT(tenant,actor) DO UPDATE SET revision=excluded.revision,limit_cents=excluded.limit_cents
        RETURNING revision,limit_cents AS "limitCents"`,[who.tenant,who.actor,input.revision+1,input.limitCents]);
      return rows[0];
    });
  }
  async preferences(who:Principal):Promise<RuntimePreferences>{
    const {rows}=await this.#db.query<RuntimePreferences>(`SELECT revision,mode,pane FROM rundo_runtime_preferences
      WHERE tenant=$1 AND actor=$2`,[who.tenant,who.actor]);
    return rows[0]??{revision:0,mode:'direct',pane:'session'};
  }
  async savePreferences(who:Principal,input:RuntimePreferences):Promise<RuntimePreferences|undefined>{
    const current=await this.preferences(who);
    if(input.revision!==current.revision)return undefined;
    if(input.mode===current.mode&&input.pane===current.pane)return current;
    if(input.revision>=1_000_000)throw invalid();
    // Revision arbitration happens in SQL, even across independent connections.
    const {rows}=await this.#db.query<RuntimePreferences>(`INSERT INTO rundo_runtime_preferences(tenant,actor,revision,mode,pane)
      VALUES($1,$2,$3+1,$4,$5) ON CONFLICT(tenant,actor) DO UPDATE SET revision=excluded.revision,
      mode=excluded.mode,pane=excluded.pane WHERE rundo_runtime_preferences.revision=$3 RETURNING revision,mode,pane`,
      [who.tenant,who.actor,input.revision,input.mode,input.pane]);
    return rows[0];
  }
  async timeline(who:Principal,id:string):Promise<TimelineItem[]>{
    const {rows}=await this.#db.query<Omit<TimelineItem,'at'>&{at:string|number}>(`SELECT e.seq,e.kind,e.state,e.at
      FROM rundo_runtime_timeline e JOIN rundo_runtime_tasks t ON t.id=e.task_id
      WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3 ORDER BY e.seq LIMIT 64`,key(who,id));
    return rows.map(row=>({...row,at:Number(row.at)}));
  }
  recordAcpRetirement(who:Principal,proof:LocalAcpExitRecord){
    if(!validLocalAcpExit(who,proof))return Promise.resolve(false);
    return this.#db.transaction(async tx=>{
      const observedAt=proof.issue?await this.#now(tx):undefined;
      const source=await this.#get(tx,who,proof.runId,true);
      if(!source||!(source.externalId===proof.externalId||source.state==='submitting'&&source.externalId===null))return false;
      const valid=await tx.query<{status:string}>(`SELECT f.status FROM rundo_runtime_final_receipts f JOIN rundo_runtime_task_workspaces w ON w.task_id=f.task_id
        WHERE f.task_id=$1 AND f.external_id=$2 AND w.workspace=$3`,[source.id,proof.externalId,proof.workspace]);
      const receipt=valid.rows[0];
      if(!receipt||proof.issue&&(source.cancelPending!==0||JSON.parse(receipt.status).state!=='failed'))return false;
      const keys=[source.id,proof.externalId,proof.workspace,proof.sessionId,proof.receiptId];
      const inserted=await tx.query(`INSERT INTO rundo_runtime_acp_retirements VALUES($1,$2,$3,$4,$5)
        ON CONFLICT DO NOTHING RETURNING task_id`,keys);
      if(inserted.rows.length===1&&proof.sourceConfigurationRevision)
        await tx.query('INSERT INTO rundo_runtime_acp_retirement_configs VALUES($1,$2)',[source.id,proof.sourceConfigurationRevision]);
      if(inserted.rows.length===1&&observedAt!==undefined)
        await tx.query('INSERT INTO rundo_runtime_acp_rate_limits VALUES($1,$2)',[source.id,observedAt]);
      const saved=(await tx.query<{revision:string|null;observedAt:number|string|null}>(`SELECT c.revision,v.observed_at AS "observedAt" FROM rundo_runtime_acp_retirements r
        LEFT JOIN rundo_runtime_acp_retirement_configs c ON c.task_id=r.task_id
      LEFT JOIN rundo_runtime_acp_rate_limits v ON v.task_id=r.task_id
        WHERE r.task_id=$1 AND r.external_id=$2 AND r.workspace=$3 AND r.session_id=$4 AND r.receipt_id=$5`,keys)).rows[0];
      return saved!==undefined&&(saved.revision??undefined)===proof.sourceConfigurationRevision&&
        (saved.observedAt!==null)===(proof.issue==='rate-limited');
    });
  }
  async acpRetirement(who:Principal,id:string,tx:Query=this.#db):Promise<RecordedAcpRetirement|undefined>{
    const {rows}=await tx.query<{workspace:string;receiptId:string;attemptId:string;threadId:string;revision:string|null;observedAt:number|string|null}>(`
      SELECT r.workspace,r.receipt_id AS "receiptId",r.external_id AS "attemptId",t.thread AS "threadId",c.revision,v.observed_at AS "observedAt"
      FROM rundo_runtime_acp_retirements r JOIN rundo_runtime_tasks t ON t.id=r.task_id AND t.external_id=r.external_id
      JOIN rundo_runtime_task_workspaces w ON w.task_id=t.id AND w.workspace=r.workspace
      LEFT JOIN rundo_runtime_acp_retirement_configs c ON c.task_id=r.task_id
      LEFT JOIN rundo_runtime_acp_rate_limits v ON v.task_id=r.task_id
      WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3 AND t.state IN ('succeeded','failed','cancelled')`,key(who,id));
    const row=rows[0];if(!row)return;
    return {scope:{tenant:who.tenant,owner:who.actor,threadId:row.threadId,workspace:row.workspace},sessionId:id,
      attemptId:row.attemptId,receiptId:row.receiptId,state:'confirmed-stopped',backgroundClear:true,
      ...(row.revision?{sourceConfigurationRevision:row.revision}:{}),
      ...(row.observedAt===null?{}:{rateLimitedAt:Number(row.observedAt)})};
  }

  async failedAcpAttempt(who:Principal,id:string,enrollment:AcpEnrollment){
    const params=failedAttemptKey(who,id,enrollment);
    if(!params)return;
    const result=await this.#db.query<Record<string,unknown>>(failedAttemptSql('rundo_runtime_'),[...params]);
    return projectFailedAcpAttempt(result.rows[0]);
  }
  async #inspectRetry(tx:Query,owner:Principal,id:string,scope:AcpEnrollment,lock=false):Promise<AcpRetryInspection|undefined>{
      const key=failedAttemptKey(owner,id,scope);
      if(!key)return;
      const task=await this.#get(tx,owner,id,lock);
      if(!task)return;
      const proof=projectFailedAcpAttempt((await tx.query<Record<string,unknown>>(
        failedAttemptSql('rundo_runtime_'),[...key])).rows[0]);
      if(!proof)return;
      const old=(await tx.query(existingRetrySql('rundo_runtime_'),[id])).rows[0];
      if(old){const receipt=replayRetry(old,proof);return receipt?{kind:'existing',proof,receipt}:undefined;}
      const pin=await this.#selectedClaim(tx,owner,task);
      if(!pin||pin.claim.selection.permission==='full'||pin.claim.selection.effort?.value==='persistent'||
        pin.claim.selection.configurationRevision!==proof.configurationRevision)return;
      return {kind:'ready',proof,text:task.text,selection:pin.claim.selection};
  }
  inspectAcpRetry(who:Principal,id:string,enrollment:AcpEnrollment){
    return this.#inspectRetry(this.#db,Object.freeze({...who}),id,Object.freeze({...enrollment}));
  }
  createPendingAcpRetry(who:Principal,id:string,enrollment:AcpEnrollment,review:AcpRetryReview){
    const owner=Object.freeze({...who}),scope=Object.freeze({...enrollment}),confirmation=Object.freeze({...review});
    return this.#db.transaction(async tx=>{
      const now=await this.#now(tx),item=await this.#inspectRetry(tx,owner,id,scope,true);
      if(!item||!matchesRetryReview(item.proof,confirmation))return;
      if(item.kind==='existing')return item.receipt;
      const {writes,receipt}=retryWrites('rundo_runtime_',item.proof,item.text,item.selection,now);
      for(const [sql,params] of writes)await tx.query(sql,params);
      return receipt;
    });
  }
  async recentFailedRetries(who:Principal,scope:AcpEnrollment,after:string){
    return this.#db.transaction(async tx=>(await tx.query<{id:string}>(retryCandidatesSql('rundo_runtime_'),
      [who.tenant,who.actor,scope.workspace,scope.configurationRevision,after,await this.#now(tx)])).rows.map(r=>r.id));
  }
  async #hasRepeatedFailure(tx:Query,who:Principal,id:string,scope:AcpEnrollment){
    const params=failedAttemptKey(who,id,scope);
    return !!params&&verifiedFailurePair((await tx.query(repeatedFailureSql('rundo_runtime_'),[...params])).rows,this.#clock());
  }
  async recentAcpRateLimits(who:Principal,driver:string,revision:string,since:number,due:boolean){
    return (await this.#db.query<{id:string}>(recentRateLimitSql('rundo_runtime_',due),
      [who.tenant,who.actor,driver,revision,since])).rows.map(row=>row.id);
  }

  async handoffRevision(who:Principal,id:string,tx:Query=this.#db){
    const {rows}=await tx.query<{revision:number}>(`SELECT COALESCE(MAX(e.seq),0) AS revision
      FROM rundo_runtime_tasks t LEFT JOIN rundo_runtime_timeline e ON e.task_id=t.id
      WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3 GROUP BY t.id`,key(who,id));
    return rows[0]?.revision;
  }

  /** Parallel to SQLite: require reviewed bindings, persist one successor and do not launch it here. */
  handoffPort(principal:Principal,authority:HandoffAuthority):HandoffPort{
    const who=Object.freeze({...principal});
    const sourceFor=async(tx:Query,plan:HandoffPlan,lock=false)=>{
      if(!validHandoffPlan(who,plan))return;
      const source=await this.#get(tx,who,plan.fromSessionId,lock);
      if((await tx.query('SELECT 1 FROM rundo_runtime_acp_retry_links WHERE source_id=$1',[plan.fromSessionId])).rows.length)return;
      if(plan.reason==='repeated-failure'&&(!authority.retiredOnly||!await this.#hasRepeatedFailure(tx,who,plan.fromSessionId,
        {workspace:plan.scope.workspace,configurationRevision:plan.sourceConfigurationRevision})))return;
      if(!source||source.thread!==plan.scope.threadId||source.externalId!==plan.fromAttemptId||
        source.approval.state!=='approved')return;
      const workspace=(await tx.query<{workspace:string}>(
        'SELECT workspace FROM rundo_runtime_task_workspaces WHERE task_id=$1',[source.id])).rows[0]?.workspace;
      if(workspace!==plan.scope.workspace)return;
      const binding=resolveHandoffAdmission(authority,plan,source.driverId);
      if(!binding)return;
      return {source,binding};
    };
    const savedClaim=async(tx:Query,id:string)=>(await tx.query<{
      source_attempt:string;plan_digest:string;fence:string;target_driver:string;successor_id:string|null;
    }>('SELECT source_attempt,plan_digest,fence,target_driver,successor_id FROM rundo_runtime_handoffs WHERE source_id=$1',[id])).rows[0];

    return Object.freeze<HandoffPort>({
      authorize:async plan=>Boolean(await sourceFor(this.#db,plan)),
      reserve:async plan=>this.#db.transaction(async tx=>{
        const permitted=await sourceFor(tx,plan,true);
        if(!permitted)return {kind:'blocked'};
        const prior=await savedClaim(tx,plan.fromSessionId);
        const isTerminal=['succeeded','failed','cancelled'].includes(permitted.source.state);
        const retired=isTerminal&&(await this.acpRetirement(who,plan.fromSessionId,tx))?.sourceConfigurationRevision===plan.sourceConfigurationRevision;
        if(authority.retiredOnly&&!retired)return {kind:'blocked'};
        if(prior){
          if(prior.plan_digest!==plan.digest||prior.source_attempt!==plan.fromAttemptId||
            prior.target_driver!==permitted.binding.targetDriverId)return {kind:'blocked'};
          if(typeof prior.successor_id==='string')return {kind:'replayed',
            receipt:{digest:plan.digest,threadId:plan.scope.threadId,successorId:prior.successor_id}};
          if(authority.retiredOnly&&retired&&await this.handoffRevision(who,plan.fromSessionId,tx)===plan.sourceRevision)
            return {kind:'acquired',fence:prior.fence};
          return {kind:'blocked'};
        }
        if(isTerminal&&!retired)return {kind:'blocked'};
        if(!['running','cancel_requested','succeeded','failed','cancelled'].includes(permitted.source.state)||
          await this.handoffRevision(who,plan.fromSessionId,tx)!==plan.sourceRevision)return {kind:'blocked'};
        if(resolveHandoffAdmission(authority,plan,permitted.source.driverId)?.targetDriverId!==permitted.binding.targetDriverId)
          return {kind:'blocked'};
        const fence=randomUUID();
        if(authority.retiredOnly)return {kind:'acquired',fence};
        await tx.query(`INSERT INTO rundo_runtime_handoffs(source_id,source_attempt,plan_digest,fence,target_driver)
          VALUES($1,$2,$3,$4,$5)`,[plan.fromSessionId,plan.fromAttemptId,plan.digest,fence,permitted.binding.targetDriverId]);
        return {kind:'acquired',fence};
      }),
      retire:authority.retire,
      enqueue:async(plan,fence,proof)=>this.#db.transaction(async tx=>{
        // Follow the normal clock-then-task lock ordering to avoid a deadlock with start or approval.
        const now=await this.#now(tx),permitted=await sourceFor(tx,plan,true);
        if(!permitted||!['succeeded','failed','cancelled'].includes(permitted.source.state)||
          !validHandoffRetirement(who,plan,proof))return;
        const retirement=await this.acpRetirement(who,plan.fromSessionId,tx);
        if(retirement?.receiptId!==proof.receiptId||retirement.sourceConfigurationRevision!==plan.sourceConfigurationRevision)return;
        const {source,binding}=permitted,prior=await savedClaim(tx,source.id);
        if(prior?(prior.plan_digest!==plan.digest||prior.source_attempt!==plan.fromAttemptId||prior.fence!==fence||
          prior.target_driver!==binding.targetDriverId||prior.successor_id!==null):
          (!authority.retiredOnly||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(fence)||
            await this.handoffRevision(who,source.id,tx)!==plan.sourceRevision))return;
        const terminal=(await tx.query<{status:string}>(`SELECT status FROM rundo_runtime_final_receipts
          WHERE task_id=$1 AND external_id=$2`,[source.id,plan.fromAttemptId])).rows[0];
        if(!terminal)return;
        const result=ResultSchema.safeParse(JSON.parse(terminal.status));
        if(!result.success||result.data.state!==source.state)return;
        // A legacy active row without a recorded workspace could be a competing writer.
        if((await tx.query(`SELECT 1 FROM rundo_runtime_tasks t
          LEFT JOIN rundo_runtime_task_workspaces w ON w.task_id=t.id
          WHERE t.tenant=$1 AND t.actor=$2 AND t.id<>$3 AND t.state IN ('submitting','running','cancel_requested')
          AND (w.workspace=$4 OR w.workspace IS NULL) LIMIT 1`,[...key(who,source.id),plan.scope.workspace])).rows.length)return;
        if(plan.artifacts.length){
          const table=(await tx.query<{present:boolean}>(`SELECT to_regclass('rundo_runtime_artifacts') IS NOT NULL AS present`)).rows[0];
          if(!table?.present)return;
          for(const item of plan.artifacts){
            if(!(await tx.query(`SELECT 1 FROM rundo_runtime_artifacts WHERE task_id=$1 AND id=$2 AND sha256=$3`,
              [source.id,item.id,item.sha256])).rows.length)return;
          }
        }
        if(!prior)await tx.query(`INSERT INTO rundo_runtime_handoffs(source_id,source_attempt,plan_digest,fence,target_driver)
          VALUES($1,$2,$3,$4,$5)`,[source.id,plan.fromAttemptId,plan.digest,fence,binding.targetDriverId]);
        // All rows, including the isolated context and operator-visible marker, commit together.
        const id=randomUUID(),approval=randomUUID();
        await tx.query(`INSERT INTO rundo_runtime_tasks
          (id,tenant,actor,channel,installation,thread,message_id,text,driver_id,state)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'queued')`,
          [id,who.tenant,who.actor,source.channel,source.installation,source.thread,'handoff:'+fence,plan.nextInstruction,binding.targetDriverId]);
        await tx.query('INSERT INTO rundo_runtime_task_workspaces VALUES($1,$2)',[id,plan.scope.workspace]);
        const context=handoffContext(plan),expiresAt=now+900_000;
        const digest=handoffStartDigest({tenant:who.tenant,actor:who.actor,workspace:plan.scope.workspace,
          thread:source.thread,channel:source.channel,installation:source.installation,
          id,driverId:binding.targetDriverId,instruction:plan.nextInstruction,approvalId:approval,expiresAt,
          sourceId:source.id,sourceAttempt:plan.fromAttemptId,retirementReceipt:proof.receiptId,planDigest:plan.digest,context});
        await tx.query("INSERT INTO rundo_runtime_approvals VALUES($1,$2,$3,$4,'pending')",[approval,id,digest,expiresAt]);
        const updated=await tx.query(`UPDATE rundo_runtime_handoffs SET successor_id=$3,retirement_receipt=$4,context_json=$5
          WHERE source_id=$1 AND fence=$2 AND successor_id IS NULL RETURNING source_id`,
          [source.id,fence,id,proof.receiptId,context]);
        if(updated.rows.length!==1)throw invalid();
        await tx.query("SELECT rundo_runtime_note($1,'handoff','queued')",[source.id]);
        // I/O may have crossed revocation, including after the writes. Throw to roll back.
        if(resolveHandoffAdmission(authority,plan,source.driverId)?.targetDriverId!==binding.targetDriverId)throw invalid();
        return {digest:plan.digest,threadId:source.thread,successorId:id};
      }),
    });
  }

  /** Worker-only projection; does not claim or start a successor. */
  async handoffLaunchPin(who:Principal,id:string){
    const {rows}=await this.#db.query<LaunchRow>(launchPinSql('rundo_runtime_'),key(who,id));
    return approvedLaunchPin(rows[0],this.#clock());
  }
  expireHandoffApprovals(who:Principal,driverId:string){
    return this.#db.transaction(async tx=>{
      const now=await this.#now(tx);
      const {rows}=await tx.query<{id:string}>(expiredHandoffApprovalsSql('rundo_runtime_'),[who.tenant,who.actor,driverId,now]);
      for(const {id} of rows)await this.#expire(tx,who,id);
      return rows.length;
    });
  }
  dueHandoffStarts(who:Principal,driverId:string,after:string,limit:number){
    if(!Number.isSafeInteger(limit)||limit<1||limit>16||after.length>36)throw invalid();
    return this.#db.transaction(async tx=>{
      const now=await this.#now(tx);
      return (await tx.query<{id:string}>(dueHandoffStartsSql('rundo_runtime_'),[who.tenant,who.actor,driverId,after,now,limit]))
        .rows.map(row=>row.id);
    });
  }
  async handoffLink(who:Principal,id:string,targetDriver:string,direction:'next'|'previous'){
    const {rows}=await this.#db.query<{id:string;state:RunState}>(
      handoffLinkSql('rundo_runtime_',direction),[...key(who,id),targetDriver]);
    return rows[0];
  }
  async handoffReview(who:Principal,id:string){
    const {rows}=await this.#db.query<LaunchRow>(launchPinSql('rundo_runtime_','review'),key(who,id));
    return approvedLaunchInput(rows[0],this.#clock());
  }
  async handoffLaunchInput(who:Principal,id:string){
    const {rows}=await this.#db.query<LaunchRow>(launchPinSql('rundo_runtime_','claim'),key(who,id));
    return approvedLaunchInput(rows[0],this.#clock());
  }
  /** Serialize against ordinary starts using the same ledger clock transaction. */
  beginHandoff(who:Principal,id:string,observe:ObserveHandoffLaunch){
    const revoked=Symbol('handoff launch revoked');
    return this.#db.transaction(async tx=>{
      const now=await this.#now(tx);
      // Cancellation also locks the task; do not overwrite a concurrent cancellation.
      if((await this.#get(tx,who,id,true))?.state!=='queued')return;
      const {rows}=await tx.query<LaunchRow>(launchPinSql('rundo_runtime_','claim'),key(who,id));
      const current=()=>Math.max(this.#clock(),now);
      const pin=approvedLaunchPin(rows[0],current());
      if(!pin||!confirmHandoffLaunch(pin,observe,current))return;
      const result=await tx.query(`UPDATE rundo_runtime_tasks SET state='submitting' WHERE ${scope}
        AND ${spendAllowsStartSql('rundo_runtime_tasks.tenant','rundo_runtime_tasks.actor','$4')}
        AND ${handoffWorkspaceFreeSql('rundo_runtime_',false)} RETURNING id`,
        [...key(who,id),Math.floor(now/86_400_000)]);
      if(result.rows.length!==1)return;
      const claimId=randomUUID();
      await tx.query('INSERT INTO rundo_runtime_handoff_launch_claims(successor_id,claim_id,action_digest) VALUES ($1,$2,$3)',[id,claimId,pin.actionDigest]);
      // An await may have crossed runtime opt-out, configuration changes, or the deadline.
      if(!confirmHandoffLaunch(pin,observe,current))throw revoked;
      return claimId;
    }).catch(error=>{if(error!==revoked)throw error;});
  }
  /** Consume the launch authorization once. Never retry spawning after a lost result. */
  authorizeHandoffLaunch(who:Principal,id:string,claimId:string,observe:ObserveHandoffLaunch){
    const revoked=Symbol('handoff launch revoked');
    return this.#db.transaction(async tx=>{
      const now=await this.#now(tx);
      if((await this.#get(tx,who,id,true))?.state!=='submitting')return false;
      const {rows}=await tx.query<LaunchRow>(launchPinSql('rundo_runtime_','verify'),[...key(who,id),claimId]);
      const current=()=>Math.max(this.#clock(),now);
      const pin=approvedLaunchPin(rows[0],current());
      if(!pin||!confirmHandoffLaunch(pin,observe,current))return false;
      const result=await tx.query(`UPDATE rundo_runtime_handoff_launch_claims SET admitted=1
        WHERE successor_id=$1 AND claim_id=$2 AND admitted=0
        AND ${spendAllowsStartSql('$3','$4','$5')} RETURNING claim_id`,
        [id,claimId,who.tenant,who.actor,Math.floor(now/86_400_000)]);
      if(result.rows.length!==1)return false;
      if(!confirmHandoffLaunch(pin,observe,current))throw revoked;
      return true;
    }).catch(error=>{if(error!==revoked)throw error;return false;});
  }
  async #now(tx:Query){
    const requested=this.#clock();
    if(!Number.isSafeInteger(requested)||requested<0||requested>Number.MAX_SAFE_INTEGER-86_400_000)throw invalid();
    const {rows}=await tx.query<{watermark:string|number}>(
      'UPDATE rundo_runtime_clock SET watermark=greatest(watermark,$1) WHERE singleton=1 RETURNING watermark',[requested]);
    const safe=Number(rows[0]?.watermark);
    if(!Number.isSafeInteger(safe)||safe<requested)throw invalid();
    return safe;
  }
  async #get(tx:Query,who:Principal,id:string,lock=false){
    const {rows}=await tx.query<Row>(`
      SELECT ${taskColumns}
      FROM rundo_runtime_tasks t JOIN rundo_runtime_approvals a ON a.task_id=t.id
      WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3 ${lock?' FOR UPDATE OF t,a':''}`,key(who,id));
    return taskFrom(rows[0]);
  }
  async webReceipt(who:Principal,messageId:string,driverId:string){
    return (await this.#db.query<{id:string}>(`SELECT id FROM rundo_runtime_tasks
      WHERE tenant=$1 AND actor=$2 AND channel='web' AND installation='runtime'
        AND thread='direct' AND message_id=$3 AND driver_id=$4
        AND ($5::text IS NULL OR EXISTS(SELECT 1 FROM rundo_runtime_task_workspaces w
          WHERE w.task_id=rundo_runtime_tasks.id AND w.workspace=$5))`,
        [who.tenant,who.actor,messageId,driverId,this.#host?.workspace??null])).rows[0]?.id;
  }
  async inWorkspace(who:Principal,id:string){
    if(!this.#host)return true;
    return (await this.#db.query(`SELECT 1 FROM rundo_runtime_tasks t
      JOIN rundo_runtime_task_workspaces w ON w.task_id=t.id
      WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3 AND w.workspace=$4`,[...key(who,id),this.#host.workspace])).rows.length===1;
  }
  async registrationUnavailable(who:Principal,id:string){
    if(!this.#host)return !!await pgPrompt(this.#db,who,id);
    const task=await this.get(who,id);
    return task?.driverId==='local-acp'&&!await pgHasRegistration(this.#db,who,id,this.#host);
  }
  get(who:Principal,id:string){return this.#get(this.#db,who,id);}
  async #selectedClaim(tx:Query,who:Principal,task:Task){
    const {rows}=await tx.query<{workspace:string|null;revision:string|null;binding:string|null;successor:string|null;
      profile:string|null;registered:string|null;messageId:string}>(`
      SELECT w.workspace,s.revision,s.binding,h.successor_id AS successor,p.revision AS profile,
        p.workspace AS registered,t.message_id AS "messageId" FROM rundo_runtime_tasks t
      LEFT JOIN rundo_runtime_task_workspaces w ON w.task_id=t.id
      LEFT JOIN rundo_runtime_acp_selections s ON s.task_id=t.id
      LEFT JOIN rundo_runtime_local_prompts p ON p.task_id=t.id
      LEFT JOIN rundo_runtime_handoffs h ON h.successor_id=t.id
      WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3`,key(who,task.id));
    const row=rows[0];
    if(!row)throw invalid();
    if(row.profile!==null){
      const gate=task.approval;
      if(row.successor||row.binding!==null||!row.workspace||row.registered!==row.workspace||task.driverId!=='local-acp'||!gate||
        gate.actionDigest!==pgStartDigest(who,task.id,task.driverId,task.text,gate.id,{workspace:row.workspace,
          revision:row.profile,expiresAt:gate.expiresAt,channel:task.channel,installation:task.installation,
          thread:task.thread,messageId:row.messageId}))throw invalid();
      return;
    }
    if(row.binding===null&&!directLocalAcp(task.driverId,task))return;
    if(row.binding!==null){
      if(row.successor||row.workspace===null)throw invalid();
      return {claim:readSelectedClaim(who,task,row.workspace,row.binding,row.revision),workspace:row.workspace};
    }
    // Preserve legacy default approvals, but never silently downgrade a lost explicit selection.
    if(!row.successor&&task.approval&&task.approval.actionDigest!==
      pgStartDigest(who,task.id,task.driverId,task.text,task.approval.id))throw invalid();
  }
  async acpSelectionForReview(who:Principal,id:string){
    const task=await this.get(who,id);
    return task?(await this.#selectedClaim(this.#db,who,task))?.claim.selection:undefined;
  }
  async #memoryRules(tx:Query,who:Principal,workspace:string){
    if((workspace!==ownerGlobalRuleScope&&!workspaceName.test(workspace)))throw invalid();
    return (await tx.query<{id:string;body:string}>(`SELECT id,body FROM rundo_runtime_memories
      WHERE tenant=$1 AND actor=$2 AND workspace=$3 ORDER BY created_at,id LIMIT 4`,[who.tenant,who.actor,workspace])).rows;
  }
  listMemoryRules(who:Principal,workspace:string){return this.#memoryRules(this.#db,who,workspace);}
  addMemoryRule(who:Principal,workspace:string,body:string){
    if((workspace!==ownerGlobalRuleScope&&!workspaceName.test(workspace))||typeof body!=='string'||body!==body.trim()||!body||
       Buffer.byteLength(body)>512||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(body))throw invalid();
    return this.#db.transaction(async tx=>{
      const now=await this.#now(tx),id=randomUUID();
      const {rows}=await tx.query<{id:string;body:string}>(`INSERT INTO rundo_runtime_memories(tenant,actor,workspace,id,body,created_at)
        SELECT $1,$2,$3,$4,$5,$6 WHERE
          (SELECT count(*) FROM rundo_runtime_memories WHERE tenant=$1 AND actor=$2 AND workspace=$3)<4
          AND NOT EXISTS(SELECT 1 FROM rundo_runtime_memories WHERE tenant=$1 AND actor=$2 AND workspace=$3 AND body=$5)
        RETURNING id,body`,[who.tenant,who.actor,workspace,id,body,now]);
      return rows[0];
    });
  }
  removeMemoryRule(who:Principal,workspace:string,id:string){
    if((workspace!==ownerGlobalRuleScope&&!workspaceName.test(workspace))||!/^[0-9a-f-]{36}$/.test(id))throw invalid();
    return this.#db.transaction(async tx=>{
      await this.#now(tx);
      const {rows}=await tx.query('DELETE FROM rundo_runtime_memories WHERE tenant=$1 AND actor=$2 AND workspace=$3 AND id=$4 RETURNING id',
        [who.tenant,who.actor,workspace,id]);
      return rows.length===1;
    });
  }
  receive(who:Principal,event:Inbound,driverId:string,ttl=900_000,session:RuntimeRoot={workspace:'default',mode:'direct'}){
    if(!Number.isSafeInteger(ttl)||ttl<1||ttl>86_400_000||!workspaceName.test(session.workspace)||session.mode!=='direct')throw invalid();
    // Capture caller-owned fields before the first asynchronous database operation.
    who={...who};event={...event};session={...session,origin:session.origin&&{...session.origin}};
    const host=driverId==='local-acp'?this.#host:undefined;
    if(host&&session.workspace==='default')session={...session,workspace:host.workspace};
    if(host&&(host.tenant!==who.tenant||host.actor!==who.actor||host.workspace!==session.workspace))throw invalid();
    const sealed=sealAcpSelection(session.acpSelection,driverId,event,session.mode),binding=sealed?.json;
    if(host&&sealed&&host.configurationRevision!==sealed.revision)throw invalid();
    const withMemories=session.applyMemories===true;
    if(withMemories&&(event.channel!=='web'||event.installation!=='runtime'||event.thread!=='direct'))throw invalid();
    const memoryInput=withMemories?createHash('sha256').update(JSON.stringify(['memory-input',session.workspace,event.text])).digest('hex'):null;
    return this.#db.transaction(async tx=>{
      // Take time before row locks consistently across transactions.
      const now=await this.#now(tx),id=randomUUID();
      const findReceipt=async()=>{
        const old=(await tx.query<{id:string;actor:string;text:string;driverId:string;memoryInput:string|null;workspace:string|null}>(`
          SELECT t.id,t.actor,t.text,t.driver_id AS "driverId",m.input_digest AS "memoryInput",w.workspace
          FROM rundo_runtime_tasks t LEFT JOIN rundo_runtime_memory_submission m ON m.task_id=t.id
          LEFT JOIN rundo_runtime_task_workspaces w ON w.task_id=t.id
          WHERE t.tenant=$1 AND t.channel=$2 AND t.installation=$3 AND t.thread=$4 AND t.message_id=$5`,
          [who.tenant,event.channel,event.installation,event.thread,event.messageId])).rows[0];
        if(!old)return undefined;
        const sameInput=old.memoryInput?old.memoryInput===memoryInput:memoryInput===null&&old.text===event.text;
        if(old.actor!==who.actor||!sameInput||old.driverId!==driverId||
          old.workspace!==null&&old.workspace!==session.workspace)throw invalid();
        const task=await this.#get(tx,who,old.id);
        if(!task||JSON.stringify((await this.#selectedClaim(tx,who,task))?.claim.selection)!==binding)throw invalid();
        return {task,duplicate:true};
      };
      // Reuse a receipt without reselecting mutable preferences. An exact replay can
      // still succeed after rules are deleted or replaced by longer text.
      if(withMemories){
        const previous=await findReceipt();
        if(previous)return previous;
      }
      const text=withMemories?checkedInitialPrompt(event.text,
        await this.#memoryRules(tx,who,ownerGlobalRuleScope),await this.#memoryRules(tx,who,session.workspace)):event.text;
      const range=host&&directLocalAcp(driverId,event)&&session.webBodyLength
        ?webSubjectRange(text,event.text,session.webBodyLength):undefined;
      const approvalId=randomUUID();
      const digest=binding?explicitStartDigest(who,id,text,session.workspace,approvalId,now+ttl,binding):
        pgStartDigest(who,id,driverId,text,approvalId,host?{workspace:host.workspace,revision:host.configurationRevision,
          expiresAt:now+ttl,channel:event.channel,installation:event.installation,thread:event.thread,messageId:event.messageId}:undefined);
      // One round trip while holding the ledger clock. The conflict path returns
      // no rows to any link, so a replay can only read the original receipt.
      // Use RETURNING throughout: sibling statements share the same snapshot.
      const created=await tx.query<Row>(`WITH fresh AS (
          INSERT INTO rundo_runtime_tasks(id,tenant,actor,channel,installation,thread,message_id,text,driver_id,state)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'queued')
            ON CONFLICT(tenant,channel,installation,thread,message_id) DO NOTHING RETURNING *
        ), linked AS (
          INSERT INTO rundo_runtime_task_workspaces(task_id,workspace)
            SELECT id,$10 FROM fresh RETURNING task_id,workspace
        ), registered AS (
          INSERT INTO rundo_runtime_local_prompts(task_id,workspace,revision)
            SELECT task_id,workspace,$11::text FROM linked WHERE $11::text IS NOT NULL
        ), subject AS (
          INSERT INTO rundo_runtime_web_subjects(task_id,start_pos,size)
            SELECT task_id,$12::int,$13::int FROM linked WHERE $12::int IS NOT NULL
        ), remembered AS (
          INSERT INTO rundo_runtime_memory_submission(task_id,input_digest)
            SELECT task_id,$14::text FROM linked WHERE $14::text IS NOT NULL
        ), gate AS (
          INSERT INTO rundo_runtime_approvals(id,task_id,action_digest,expires_at,state)
            SELECT $15,task_id,$16,$17::bigint,'pending' FROM linked RETURNING *
        ) SELECT ${taskColumns} FROM fresh t JOIN gate a ON a.task_id=t.id
          WHERE t.tenant=$2 AND t.actor=$3`,
        [id,who.tenant,who.actor,event.channel,event.installation,event.thread,event.messageId,text,driverId,
          session.workspace,host&&!binding?host.configurationRevision:null,range?.start??null,range?.size??null,
          memoryInput,approvalId,digest,now+ttl]);
      const task=taskFrom(created.rows[0]);
      if(!task){
        const duplicate=await findReceipt();
        if(!duplicate||duplicate.task.id===id)throw invalid();
        return duplicate;
      }
      if(session.feishuRegistration){
        if(event.channel!=='feishu'||!/^[0-9a-f]{64}$/.test(session.feishuRegistration))throw invalid();
        await tx.query('INSERT INTO rundo_runtime_feishu_review_bindings VALUES($1,$2)',[id,session.feishuRegistration]);
      }
      if(sealed)await tx.query('INSERT INTO rundo_runtime_acp_selections(task_id,revision,binding) VALUES($1,$2,$3)',[id,sealed.revision,sealed.json]);
      if(session.origin&&event.channel==='dingtalk')
        await tx.query("INSERT INTO rundo_runtime_origin_inputs(event_key,binding,kind,thread,expires_at,state) VALUES($1,$2,'task','',0,'task')",
          [originInputKey(who.tenant,event),session.origin.binding]);
      if(session.origin)await tx.query('INSERT INTO rundo_runtime_origin_routes(task_id,binding,seal,audience,mode,created_at) VALUES($1,$2,$3,$4,$5,$6)',
        originValues(session.origin,who,event,driverId,session.workspace,id,approvalId,digest,now));
      if(session.intakeNotice)await tx.query("INSERT INTO rundo_runtime_intake_receipts VALUES($1,$2,$3,'pending')",
        [id,session.intakeNotice,now+intakeReceiptTtl]);
      // Only freshly committed signed root intake may enroll a shared review candidate;
      // both the new task and its candidate write roll back if either operation fails.
      const receipt={task,duplicate:false};
      if(session.recordSignedRoot)await session.recordSignedRoot(tx,who,event,receipt);
      return receipt;
    });
  }
  async decideApproval(who:Principal,id:string,input:ApprovalDecision&{confirmAccess?:'full'}){
    let changed=false;
    const result=await this.#db.transaction(async tx=>{
      const now=await this.#now(tx),task=await this.#get(tx,who,id,true);
      if(!task)return undefined;
      const gate=task.approval;
      if(!['approve','reject'].includes(input.decision)||gate.id!==input.approvalId||gate.actionDigest!==input.actionDigest)throw invalid();
      const desired=input.decision==='approve'?'approved':'rejected';
      if(desired==='approved'){
        const selected=await this.#selectedClaim(tx,who,task);
        if((selected?.claim.selection.permission==='full')!==(input.confirmAccess==='full'))throw invalid();
      }
      if(gate.state===desired)return task;
      if(desired==='approved'&&this.#host&&task.driverId==='local-acp'&&!await pgHasRegistration(tx,who,id,this.#host))throw invalid();
      if(task.state!=='queued'||gate.state!=='pending'||gate.expiresAt<=now)throw invalid();
      await tx.query('UPDATE rundo_runtime_approvals SET state=$2 WHERE task_id=$1',[id,desired]);
      if(desired==='rejected')await tx.query("UPDATE rundo_runtime_tasks SET state='cancelled' WHERE "+scope,key(who,id));
      changed=desired==='approved';
      return this.#get(tx,who,id);
    });
    if(changed)try{this.#wake?.();}catch{/* Same SQL ledger is still scanned. */}
    return result;
  }
  async #expire(tx:Query,who:Principal,id:string){
    await tx.query("UPDATE rundo_runtime_approvals SET state='expired' WHERE task_id=$1",[id]);
    await tx.query("UPDATE rundo_runtime_tasks SET state='cancelled' WHERE "+scope,key(who,id));
  }
  expireApproval(who:Principal,id:string){
    return this.#db.transaction(async tx=>{
      const now=await this.#now(tx),task=await this.#get(tx,who,id,true);
      if(task?.state!=='queued'||!['pending','approved'].includes(task.approval.state)||task.approval.expiresAt>now)return false;
      await this.#expire(tx,who,id);return true;
    });
  }
  async begin(who:Principal,id:string){
    return await this.#begin(who,id)===true;
  }
  async beginForEnrollment(who:Principal,id:string,enrollment:AcpEnrollment){
    return await this.#begin(who,id,undefined,{...enrollment})===true;
  }
  consumeLocalPrompt(who:Principal,id:string,gate:string,digest:string,actual:AcpEnrollment){
    who={...who};actual={...actual};
    return this.#db.transaction(async tx=>{
      const now=await this.#now(tx),task=await this.#get(tx,who,id,true),host=this.#host;
      if(!host||!task||task.driverId!=='local-acp'||await this.#selectedClaim(tx,who,task))return false;
      const pin=await pgPrompt(tx,who,id);
      if(!pin||!matchesRegistration({...who,...pin},host)||!await pgStartsAllowed(tx,who))return false;
      const grant=task.approval;
      const budget=(await tx.query(`SELECT 1 WHERE ${spendAllowsStartSql('$1','$2','$3')}`,
        [who.tenant,who.actor,Math.floor(now/86_400_000)])).rows.length===1;
      // Recheck time after any lock contention. A rollback cannot transfer a permit.
      if(!permitsFirstPrompt({expected:host,actual:{...who,...actual},now:Math.max(now,this.#clock()),state:task.state,
        cancelled:task.cancelPending!==0,attached:task.externalId!==null,parentLive:true,approved:grant.state==='approved',
        approvalMatches:grant.id===gate&&grant.actionDigest===digest,promptSpent:pin.spent,
        ready:budget&&host.current(),expiresAt:grant.expiresAt}))return false;
      return (await tx.query(`UPDATE rundo_runtime_local_prompts SET spent=true WHERE task_id=$1
        AND workspace=$2 AND revision=$3 AND NOT permit AND NOT spent RETURNING task_id`,
        [id,actual.workspace,actual.configurationRevision])).rows.length===1;
    });
  }
  refuseLocalPrompt(who:Principal,id:string,gate:string,digest:string,reason?:AcpRefusal){
    who={...who};
    return this.#db.transaction(async tx=>{
      await this.#now(tx);
      const task=await this.#get(tx,who,id,true);
      if(task?.state!=='submitting'||task.externalId!==null||task.driverId!=='local-acp'||
        task.approval.state!=='approved'||task.approval.id!==gate||task.approval.actionDigest!==digest)return false;
      return (await tx.query(`UPDATE rundo_runtime_tasks SET state=CASE WHEN cancel_pending THEN 'cancelled' ELSE 'failed' END,
        summary=CASE WHEN cancel_pending THEN NULL ELSE $4 END,retry_at=0
        WHERE ${scope} AND state='submitting' AND external_id IS NULL
        AND EXISTS(SELECT 1 FROM rundo_runtime_local_prompts p WHERE p.task_id=$3 AND NOT p.spent)
        AND NOT EXISTS(SELECT 1 FROM rundo_runtime_acp_selections s WHERE s.task_id=$3)
        AND NOT EXISTS(SELECT 1 FROM rundo_runtime_handoffs h WHERE h.successor_id=$3)
        RETURNING id`,[...key(who,id),acpRefusalSummary(reason)])).rows.length===1;
    });
  }
  async beginSelectedAcp(who:Principal,id:string,enrollment:AcpEnrollment){
    if(!enrollment)return;
    const result=await this.#begin(who,id,{...enrollment});
    return typeof result==='object'?result:undefined;
  }
  #begin(who:Principal,id:string,enrollment?:AcpEnrollment,actual?:AcpEnrollment){
    who={...who};
    return this.#db.transaction(async tx=>{
      const now=await this.#now(tx),task=await this.#get(tx,who,id,true);
      if(task?.state!=='queued'||task.cancelPending||task.approval.state!=='approved')return false;
      if(task.approval.expiresAt<=now){await this.#expire(tx,who,id);return false;}
      const pin=await this.#selectedClaim(tx,who,task);
      if(enrollment?(!pin||pin.claim.selection.configurationRevision!==enrollment.configurationRevision||
        pin.workspace!==enrollment.workspace):Boolean(pin))return false;
      const host=this.#host,physical=await pgPrompt(tx,who,id);
      if(physical&&(!actual||physical.spent||!matchesRegistration({...who,...actual},host)))return false;
      if(host&&task.driverId==='local-acp'&&(!await pgHasRegistration(tx,who,id,host)||!await pgStartsAllowed(tx,who)||
        !host.current()))return false;
      if(physical)await tx.query('UPDATE rundo_runtime_local_prompts SET permit=true WHERE task_id=$1',[id]);
      const {rows}=await tx.query(`UPDATE rundo_runtime_tasks SET state='submitting' WHERE ${scope}
        AND NOT EXISTS(SELECT 1 FROM rundo_runtime_handoffs h WHERE h.successor_id=rundo_runtime_tasks.id)
        AND ${spendAllowsStartSql('rundo_runtime_tasks.tenant','rundo_runtime_tasks.actor','$4')}
        AND ${handoffWorkspaceFreeSql('rundo_runtime_',true)} RETURNING id`,
        [...key(who,id),Math.floor(now/86_400_000)]);
      if(physical)await tx.query('UPDATE rundo_runtime_local_prompts SET permit=false WHERE task_id=$1',[id]);
      if(!rows.length||!pin)return rows.length===1;
      const claimId=randomUUID();
      if(!(await tx.query('UPDATE rundo_runtime_acp_selections SET claim_id=$1 WHERE task_id=$2 AND claim_id IS NULL RETURNING task_id',[claimId,id])).rows.length)throw invalid();
      return Object.freeze({...pin.claim,claimId});
    });
  }
  async due(driverId:string,limit=16,acceptsNewRun=true,execution?:Readonly<{owner:Principal;localHandles?:readonly string[];enrollment?:AcpEnrollment}>){
    return (await this.nextBatch(driverId,limit,acceptsNewRun,execution)).map(({id,tenant,actor,starts})=>({id,tenant,actor,starts}));
  }
  /** Suspension must not hide a durable stop requested through another
   * instance. Do not touch the admission clock, recovery cursor, or queue. */
  async pendingLocalStops(who:Principal,driverId:string,handles:readonly string[]){
    if(!handles.length)return [];
    if(handles.length>64||!handles.every(handle=>externalKey.test(handle)))throw invalid();
    const {rows}=await this.#db.query<{id:string}>(`SELECT id FROM rundo_runtime_tasks
      WHERE tenant=$1 AND actor=$2 AND driver_id=$3 AND external_id=ANY($4::text[])
      AND state='cancel_requested' AND cancel_pending ORDER BY id LIMIT 64`,[who.tenant,who.actor,driverId,handles]);
    return rows.map(row=>row.id);
  }
  nextBatch(driverId:string,limit=16,acceptsNewRun=true,execution?:Readonly<{owner:Principal;localHandles?:readonly string[];enrollment?:AcpEnrollment}>){
    if(!Number.isSafeInteger(limit)||limit<1||limit>64)throw invalid();
    const scope=JSON.stringify([driverId,execution?.owner.tenant,execution?.owner.actor]);
    const after=this.#cursor?.scope===scope?this.#cursor:undefined;
    return this.#db.transaction(async tx=>{
      const now=await this.#now(tx);
      type Job=Principal&{id:string;lane:number;priority:string|number};
      const filter=`t.driver_id=$1 AND ($6::text IS NULL OR (t.tenant=$6 AND t.actor=$7))`;
      const poll=(wrap:boolean)=>`(SELECT t.id,t.tenant,t.actor,${wrap?1:0} AS lane,t.retry_at AS priority
        FROM rundo_runtime_tasks t WHERE ${filter}
          AND t.state IN ('submitting','running','cancel_requested') AND t.retry_at<=$2
          AND (t.retry_at,t.id)${wrap?'<=':'>'}($15::bigint,$16::text)
          AND ${notUnattachedHandoffSql('rundo_runtime_','t')} AND ${noUnattachedAcpSelectionSql('rundo_runtime_','t')}
          AND ($8::text[] IS NULL OR t.external_id=ANY($8::text[]))
        ORDER BY t.retry_at,t.id LIMIT $4)`;
      const indexedOwner=`w.driver_id=$1 AND ($6::text IS NULL OR (w.tenant=$6 AND w.actor=$7))`;
      const waiting=`FROM rundo_runtime_work_index w
        JOIN rundo_runtime_tasks t ON t.id=w.task_id AND t.tenant=w.tenant AND t.actor=w.actor AND t.driver_id=w.driver_id
        JOIN rundo_runtime_approvals a ON a.task_id=t.id AND a.expires_at=w.expires_at
        WHERE ${indexedOwner} AND t.state='queued'`;
      // Seek in expiry order, then probe the unique task and grant. The
      // lateral lookup avoids joining and sorting the whole expired queue.
      // Only the outer LIMIT bounds the number of eligible jobs.
      const expired=`(SELECT t.id,t.tenant,t.actor,2 AS lane,w.expires_at AS priority
        FROM rundo_runtime_work_index w CROSS JOIN LATERAL (
          SELECT r.id,r.tenant,r.actor FROM rundo_runtime_tasks r
          JOIN rundo_runtime_approvals a ON a.task_id=r.id
          WHERE r.id=w.task_id AND r.tenant=w.tenant AND r.actor=w.actor AND r.driver_id=w.driver_id
            AND r.state='queued' AND a.state IN ('pending','approved') AND a.expires_at=w.expires_at LIMIT 1
        ) t
        WHERE ${indexedOwner} AND w.lane IN (1,2) AND w.expires_at<=$2
        ORDER BY w.expires_at,w.task_id LIMIT $4)`;
      // Independent, bounded lanes keep a recovery backlog from starving new starts or expiry.
      // A single statement gives all lanes the same snapshot even at READ COMMITTED.
      const {rows}=await tx.query<Job>(`
        ${poll(false)} ${after?'UNION ALL '+poll(true):''}
        UNION ALL
        ${expired}
        UNION ALL
        (SELECT t.id,t.tenant,t.actor,3 AS lane,w.expires_at AS priority ${waiting}
          AND $3 AND w.lane=2 AND w.expires_at>$2 AND a.state='approved' AND NOT t.cancel_pending
          AND ($11::text IS NULL OR (w.tenant=$13 AND w.actor=$14 AND w.revision=$11 AND w.workspace=$12))
          AND ${spendAllowsStartSql('t.tenant','t.actor','$5')}
          AND NOT EXISTS(SELECT 1 FROM rundo_runtime_handoffs h WHERE h.successor_id=t.id)
          AND ${runnableAcpSelectionSql('rundo_runtime_')}
          AND (($11::text IS NULL AND NOT EXISTS(SELECT 1 FROM rundo_runtime_local_prompts p WHERE p.task_id=t.id)) OR
            (t.driver_id='local-acp' AND t.tenant=$13 AND t.actor=$14 AND (
              EXISTS(SELECT 1 FROM rundo_runtime_local_prompts p WHERE p.task_id=t.id AND p.revision=$11 AND p.workspace=$12 AND NOT p.spent) OR
              EXISTS(SELECT 1 FROM rundo_runtime_acp_selections s WHERE s.task_id=t.id AND s.revision=$11))))
          AND ${handoffWorkspaceFreeSql('rundo_runtime_',true,'t')}
          ORDER BY w.expires_at,w.task_id LIMIT $4)
        ORDER BY lane,priority,id`,[driverId,now,acceptsNewRun,limit,Math.floor(now/86_400_000),
          execution?.owner.tenant??null,execution?.owner.actor??null,execution?.localHandles??null,execution?.enrollment?.configurationRevision??null,execution?.enrollment?.workspace??null,
          driverId==='local-acp'?this.#host?.configurationRevision??null:null,this.#host?.workspace??null,
          this.#host?.tenant??null,this.#host?.actor??null,after?.retry??-1,after?.id??'']);
      const live=rows.filter(job=>job.lane<2);
      const jobs=scheduleBatch(limit,live,rows.filter(job=>job.lane===2),rows.filter(job=>job.lane===3));
      const last=jobs.findLast(job=>job.lane<2);
      this.#cursor=last&&(live.length>=limit||last!==live.at(-1))?{scope,retry:last.priority,id:last.id}:undefined;
      return jobs.map(({tenant,actor,id,lane})=>({tenant,actor,id,starts:Number(lane===3),expire:lane===2}));
    });
  }
  recordTool(who:Principal,id:string,externalId:string,event:RuntimeToolActivity){
    if(!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(externalId)||!validRuntimeToolActivity(event))return Promise.resolve(false);
    return this.#db.transaction(async tx=>{
      const task=await this.#get(tx,who,id,true);
      if(!task||!((task.state==='submitting'&&task.externalId===null)||
        (['running','cancel_requested'].includes(task.state)&&task.externalId===externalId)))return false;
      const count=(await tx.query<{n:number}>('SELECT COUNT(*)::int AS n FROM rundo_runtime_tool_activity WHERE task_id=$1',[id])).rows[0]?.n;
      if(count===undefined||count>=64)return false;
      return (await tx.query('INSERT INTO rundo_runtime_tool_activity VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING 1',
        [id,externalId,event.key,event.kind,event.status])).rows.length===1;
    });
  }
  async toolSummary(who:Principal,id:string){
    return (await this.#db.query<RuntimeToolSummary>(`SELECT a.kind,a.status,COUNT(*)::int AS count FROM rundo_runtime_tool_activity a
      JOIN rundo_runtime_tasks t ON t.id=a.task_id AND t.external_id=a.external_id
      WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3 GROUP BY a.kind,a.status ORDER BY a.kind,a.status`,key(who,id))).rows;
  }
  recordUsage(who:Principal,id:string,externalId:string,event:RuntimeUsage){
    if(!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(externalId)||!validRuntimeUsage(event))return Promise.resolve(false);
    return this.#db.transaction(async tx=>{
      const now=validReportedMicros(event.usdMicros)?await this.#now(tx):0;
      const task=await this.#get(tx,who,id,true);
      if(!task||!((task.state==='submitting'&&task.externalId===null)||
        (['running','cancel_requested'].includes(task.state)&&task.externalId===externalId)))return false;
      const {rows}=await tx.query<{n:number;known:boolean}>(`SELECT COUNT(*)::int AS n,
        COALESCE(bool_or(external_id=$2),false) AS known FROM rundo_runtime_context_usage WHERE task_id=$1`,[id,externalId]);
      if(!rows[0]||(!rows[0].known&&rows[0].n>=4))return false;
      await tx.query(`INSERT INTO rundo_runtime_context_usage VALUES($1,$2,$3,$4)
        ON CONFLICT(task_id,external_id) DO UPDATE SET used=excluded.used,size=excluded.size`,[id,externalId,event.used,event.size]);
      if(validReportedMicros(event.usdMicros)){
        const {rows}=await tx.query<{amount:string|number}>(`SELECT COALESCE(SUM(usd_delta),0) AS amount
          FROM rundo_runtime_reported_spend WHERE task_id=$1 AND external_id=$2`,[id,externalId]);
        const amount=Number(rows[0]?.amount);
        if(validSpentSum(amount)&&event.usdMicros>=amount){
          await tx.query(`INSERT INTO rundo_runtime_reported_spend VALUES($1,$2,$3,$4)
            ON CONFLICT(task_id,external_id,day) DO UPDATE SET usd_delta=rundo_runtime_reported_spend.usd_delta+excluded.usd_delta`,
            [id,externalId,Math.floor(now/86_400_000),event.usdMicros-amount]);
        }
      }
      return true;
    });
  }
  reportedSpend(who:Principal){
    return this.#db.transaction(async tx=>{
      const day=Math.floor(await this.#now(tx)/86_400_000);
      const {rows}=await tx.query<{amount:string|number|null}>(`SELECT SUM(s.usd_delta) AS amount FROM rundo_runtime_reported_spend s
        JOIN rundo_runtime_tasks t ON t.id=s.task_id AND t.external_id=s.external_id
        WHERE t.tenant=$1 AND t.actor=$2 AND s.day=$3`,[who.tenant,who.actor,day]);
      const amount=rows[0]?.amount;
      const total=amount===null||amount===undefined?null:Number(amount);
      return {dayUtc:new Date(day*86_400_000).toISOString().slice(0,10),usdMicros:validSpentSum(total)?total:null};
    });
  }
  appendOutput(who:Principal,id:string,externalId:string,messageId:string,text:string){
    const valid=(value:string)=>/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value);
    const size=Buffer.byteLength(text);
    if(!valid(externalId)||!valid(messageId)||!size)return Promise.resolve(false);
    return this.#db.transaction(async tx=>{
      const task=await this.#get(tx,who,id,true);
      // The exact attached execution controls which pre-ack chunks can later be seen.
      if(!task||!((task.state==='submitting'&&task.externalId===null)||
        (['running','cancel_requested'].includes(task.state)&&task.externalId===externalId)))return false;
      if((await tx.query('SELECT 1 FROM rundo_runtime_incomplete_output WHERE task_id=$1 AND external_id=$2',[id,externalId])).rows.length)return false;
      const {rows}=await tx.query<{cursor:number;bytes:string|number}>(`SELECT COALESCE(MAX(seq),0) AS cursor,
        COALESCE(SUM(size),0) AS bytes FROM rundo_runtime_output WHERE task_id=$1`,[id]);
      const seq=(rows[0]?.cursor??outputRetention.maxFrames)+1;
      if(seq>outputRetention.maxFrames||Number(rows[0]?.bytes)+size>outputRetention.maxBytes||
        !text.isWellFormed()||text.includes('\0')){
        await this.#markIncomplete(tx,who,id,externalId);
        return false;
      }
      await tx.query('INSERT INTO rundo_runtime_output VALUES($1,$2,$3,$4,$5,$6)',[id,seq,externalId,messageId,text,size]);
      return true;
    });
  }
  async #markIncomplete(tx:Query,who:Principal,id:string,externalId:string){
    return (await tx.query(`INSERT INTO rundo_runtime_incomplete_output
      SELECT t.id,$4 FROM rundo_runtime_tasks t WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3
        AND ((t.state='submitting' AND t.external_id IS NULL) OR (t.state IN ('running','cancel_requested') AND t.external_id=$4))
        AND (SELECT COUNT(*) FROM rundo_runtime_incomplete_output WHERE task_id=t.id)<4
      ON CONFLICT DO NOTHING RETURNING task_id`,[...key(who,id),externalId])).rows.length===1;
  }
  async markOutputIncomplete(who:Principal,id:string,externalId:string){
    if(!externalKey.test(externalId))return false;
    return this.#db.transaction(async tx=>{
      if(!await this.#get(tx,who,id,true))return false;
      return this.#markIncomplete(tx,who,id,externalId);
    });
  }
  async outputIncomplete(who:Principal,id:string){
    return (await this.#db.query(`SELECT 1 FROM rundo_runtime_tasks t JOIN rundo_runtime_incomplete_output f
      ON f.task_id=t.id AND f.external_id=t.external_id WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3`,key(who,id))).rows.length===1;
  }
  async readOutput(who:Principal,id:string,after:number){
    if(!Number.isSafeInteger(after)||after<0||after>outputRetention.maxFrames)throw invalid();
    return (await this.#db.query<{seq:number;messageId:string;text:string}>(`
      SELECT o.seq,o.message_id AS "messageId",o.body AS text FROM rundo_runtime_tasks t
      JOIN rundo_runtime_output o ON o.task_id=t.id AND o.external_id=t.external_id
      WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3 AND o.seq>$4 ORDER BY o.seq LIMIT ${outputRetention.pageSize}`,[...key(who,id),after])).rows;
  }
  inbox(who:Principal,driverId:string,sources:RuntimeExternalSources={},handoffOnly=false){
    return postgresInbox(this.#db,who,driverId,sources,handoffOnly,this.#host?.workspace);
  }
  async sessionTree(who:Principal,id:string){
    const {rows}=await this.#db.query<{id:string;state:RunState;elapsed:string|number|null;contextUsed:number|null;contextSize:number|null}>(`
      SELECT t.id,t.state,u.used AS "contextUsed",u.size AS "contextSize",CASE WHEN start.at IS NULL THEN NULL
        WHEN finish.at IS NOT NULL THEN GREATEST(0,finish.at-start.at)
        WHEN t.state IN ('running','cancel_requested') THEN GREATEST(0,(extract(epoch FROM clock_timestamp())*1000)::bigint-start.at)
        ELSE NULL END AS elapsed
      FROM rundo_runtime_tasks t
      LEFT JOIN rundo_runtime_context_usage u ON u.task_id=t.id AND u.external_id=t.external_id
      LEFT JOIN rundo_runtime_timeline start ON start.task_id=t.id AND start.kind='task' AND start.state='running'
      LEFT JOIN rundo_runtime_timeline finish ON finish.task_id=t.id AND finish.kind='task'
        AND finish.state=t.state AND finish.state IN ('succeeded','failed','cancelled')
      WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3`,key(who,id));
    return rows.map(({id,state,elapsed,contextUsed,contextSize})=>({id,state,contextUsed,contextSize,mode:'direct' as const,depth:0,parentId:null,
      elapsedMs:elapsed===null?null:Number(elapsed)}));
  }
  async attach(who:Principal,id:string,externalId:string){
    await this.#attach(who,id,externalId,null);
  }
  async attachHandoff(who:Principal,id:string,claimId:string,externalId:string){
    return externalKey.test(externalId)&&await this.#attach(who,id,externalId,claimId);
  }
  failUnsentAcpLogin(who:Principal,id:string,approvalId:string,digest:string,claimId:string|null){
    return this.#db.transaction(async tx=>{
      // Serialize with selected prompt admission, then check the permit using the fresh snapshot.
      await this.#now(tx);
      if((await this.#get(tx,who,id,true))?.state!=='submitting')return false;
      if((await pgPrompt(tx,who,id))?.spent)return false;
      return (await tx.query(unsentAcpLoginSql('rundo_runtime_')+' RETURNING id',[
        ...key(who,id),approvalId,digest,claimId,acpLoginRequiredSummary])).rows.length===1;
    });
  }
  failUnsentSelectedAcp(who:Principal,id:string,claimId:string){
    return this.#db.transaction(async tx=>{
      // Take the same clock → task locks as prompt admission. The permit check must run in
      // a new READ COMMITTED statement after waiting, not a snapshot from before the lock.
      await this.#now(tx);
      if((await this.#get(tx,who,id,true))?.state!=='submitting')return false;
      return (await tx.query(`UPDATE rundo_runtime_tasks SET state=CASE WHEN cancel_pending THEN 'cancelled' ELSE 'failed' END,
        summary='未发送任务提示：启动授权或已选设置未确认，请重新提交。' WHERE ${scope} AND state='submitting' AND external_id IS NULL
        AND EXISTS(SELECT 1 FROM rundo_runtime_acp_selections s WHERE s.task_id=rundo_runtime_tasks.id AND s.claim_id=$4)
        AND NOT EXISTS(SELECT 1 FROM rundo_runtime_acp_prompt_permits p WHERE p.task_id=rundo_runtime_tasks.id) RETURNING id`,[...key(who,id),claimId])).rows.length===1;
    });
  }
  selectedAcpAdmission(who:Principal,id:string,claimId:string,enrollment:AcpEnrollment,consumePrompt:boolean){
    return this.#db.transaction(async tx=>{
      const now=await this.#now(tx),task=await this.#get(tx,who,id,true);
      if(!task||task.state!=='submitting'||task.cancelPending!==0||task.externalId!==null||task.approval.state!=='approved'||
        task.approval.expiresAt<=now)return false;
      const pin=await this.#selectedClaim(tx,who,task);
      if(!pin||pin.workspace!==enrollment.workspace||pin.claim.selection.configurationRevision!==enrollment.configurationRevision)return false;
      if(this.#host&&(!matchesRegistration({...who,...enrollment},this.#host)||!await pgStartsAllowed(tx,who)||!this.#host.current()))return false;
      const {rows}=await tx.query(`SELECT 1 FROM rundo_runtime_acp_selections s WHERE s.task_id=$1 AND s.claim_id=$2
        AND NOT EXISTS(SELECT 1 FROM rundo_runtime_acp_prompt_permits p WHERE p.task_id=s.task_id)
        AND ${spendAllowsStartSql('$3','$4','$5')}`,[id,claimId,who.tenant,who.actor,Math.floor(now/86_400_000)]);
      if(!rows.length||task.approval.expiresAt<=this.#clock())return false;
      if(consumePrompt)await tx.query('INSERT INTO rundo_runtime_acp_prompt_permits VALUES($1,$2)',[id,claimId]);
      return true;
    });
  }
  async attachSelectedAcp(who:Principal,id:string,claimId:string,externalId:string){
    return typeof claimId==='string'&&/^[0-9a-f-]{36}$/.test(claimId)&&externalKey.test(externalId)&&await this.#attach(who,id,externalId,null,claimId);
  }
  #attach(who:Principal,id:string,externalId:string,claimId:string|null,selectedId:string|null=null){
    return this.#db.transaction(async tx=>{
      const {rows}=await tx.query<{cancelPending:boolean}>(`UPDATE rundo_runtime_tasks SET external_id=$4,retry_at=0,
        state=CASE WHEN cancel_pending THEN 'cancel_requested' ELSE 'running' END
        WHERE ${scope} AND state='submitting' AND external_id IS NULL
        AND NOT EXISTS(SELECT 1 FROM rundo_runtime_local_prompts p WHERE p.task_id=rundo_runtime_tasks.id AND NOT p.spent)
        AND NOT EXISTS(SELECT 1 FROM rundo_runtime_handoff_launch_claims h WHERE h.successor_id=rundo_runtime_tasks.id
          AND ($5::text IS NULL OR h.claim_id<>$5 OR h.admitted=0))
        AND ($5::text IS NULL OR EXISTS(SELECT 1 FROM rundo_runtime_handoff_launch_claims h WHERE h.successor_id=rundo_runtime_tasks.id))
        AND (($6::text IS NULL AND NOT EXISTS(SELECT 1 FROM rundo_runtime_acp_selections s WHERE s.task_id=rundo_runtime_tasks.id)) OR
          EXISTS(SELECT 1 FROM rundo_runtime_acp_prompt_permits p WHERE p.task_id=rundo_runtime_tasks.id AND p.claim_id=$6))
        RETURNING cancel_pending AS "cancelPending"`,[...key(who,id),externalId,claimId,selectedId]);
      if(!rows[0])return false;
      // A fast ACP turn can report before its start acknowledgement is attached.
      // Unmatched receipts cannot finalize a different execution or replace its result.
      const receipt=(await tx.query<{status:string}>(`SELECT status FROM rundo_runtime_final_receipts
        WHERE task_id=$1 AND external_id=$2`,[id,externalId])).rows[0];
      if(!receipt)return true;
      const status=ResultSchema.parse(JSON.parse(receipt.status));
      if(status.state==='running'||(status.state==='cancelled'&&!rows[0].cancelPending))throw invalid();
      await this.#finish(tx,who,id,externalId,status);
      return true;
    });
  }
  async recordLocalFinal(who:Principal,id:string,externalId:string,value:Exclude<RemoteStatus,{state:'running'}>){
    const parsed=ResultSchema.safeParse(value);
    if(!externalKey.test(externalId)||!parsed.success||parsed.data.state==='running')return false;
    const status=parsed.data,serialized=JSON.stringify(status);
    return this.#db.transaction(async tx=>{
      const task=await this.#get(tx,who,id,true);
      if(!task||(status.state==='cancelled'&&task.cancelPending!==1))return false;
      const previous=(await tx.query<{externalId:string;status:string}>(`SELECT external_id AS "externalId",status
        FROM rundo_runtime_final_receipts WHERE task_id=$1`,[id])).rows[0];
      if(previous)return previous.externalId===externalId&&previous.status===serialized;
      const attached=task.externalId===externalId&&['running','cancel_requested'].includes(task.state);
      if(!attached&&!(task.state==='submitting'&&task.externalId===null))return false;
      // Hold the same task row lock as attach. Whichever arrives second commits the terminal state.
      await tx.query('INSERT INTO rundo_runtime_final_receipts VALUES($1,$2,$3)',[id,externalId,serialized]);
      if(attached)await this.#finish(tx,who,id,externalId,status);
      return true;
    });
  }
  claimRecoveryProbe(who:Principal,id:string){
    return this.#db.transaction(async tx=>{
      const now=await this.#now(tx);
      const {rows}=await tx.query(`UPDATE rundo_runtime_tasks SET retry_at=$4 WHERE ${scope} AND retry_at<=$5
        AND state IN ('submitting','running','cancel_requested')
        AND ${notUnattachedHandoffSql('rundo_runtime_','rundo_runtime_tasks')} AND ${noUnattachedAcpSelectionSql('rundo_runtime_','rundo_runtime_tasks')} RETURNING id`,[...key(who,id),now+delay,now]);
      return rows.length===1;
    });
  }
  async deferRecovery(who:Principal,id:string){
    await this.#db.transaction(async tx=>{
      const now=await this.#now(tx);
      await tx.query('UPDATE rundo_runtime_tasks SET retry_at=$4 WHERE '+scope,[...key(who,id),now+delay]);
    });
  }
  async clearRecovery(who:Principal,id:string){
    await this.#db.query('UPDATE rundo_runtime_tasks SET retry_at=0 WHERE '+scope,key(who,id));
  }
  async finish(who:Principal,id:string,externalId:string,result:Exclude<RemoteStatus,{state:'running'}>){
    await this.#finish(this.#db,who,id,externalId,result);
  }
  async #finish(tx:Query,who:Principal,id:string,externalId:string,result:Exclude<RemoteStatus,{state:'running'}>){
    if(!['succeeded','failed','cancelled'].includes(result.state))throw invalid();
    await tx.query(`UPDATE rundo_runtime_tasks SET state=$5,summary=$6,retry_at=0 WHERE ${scope}
      AND external_id=$4 AND state IN ('running','cancel_requested')`,
    [...key(who,id),externalId,result.state,result.state==='cancelled'?null:result.summary]);
  }
  async flagCancel(who:Principal,id:string,feishu?:Readonly<{installation:string;thread:string}>,handoff?:Readonly<{driverId:string;externalId:string;workspace:string}>){
    let changed=false;
    const result=await this.#db.transaction(async tx=>{
      const task=await this.#get(tx,who,id,true);
      // Check immutable source inside the same transaction that applies the stop intent.
      if(feishu&&(task?.channel!=='feishu'||task.installation!==feishu.installation||task.thread!==feishu.thread))return undefined;
      // Stop-and-handoff may never stop a different attempt or a queued task.
      if(handoff&&(task?.driverId!==handoff.driverId||task.externalId!==handoff.externalId||
        task.state!=='running'||task.cancelPending!==0||task.approval?.state!=='approved'||
        (await tx.query('SELECT 1 FROM rundo_runtime_task_workspaces WHERE task_id=$1 AND workspace=$2',[id,handoff.workspace])).rows.length===0))return undefined;
      if(!task||!['queued','submitting','running'].includes(task.state))return task;
      const beforeLaunch=task.state==='submitting'&&(await tx.query(
        'SELECT 1 FROM rundo_runtime_handoff_launch_claims WHERE successor_id=$1 AND admitted=0',[id])).rows.length>0;
      const state=task.state==='queued'||beforeLaunch?'cancelled':task.state==='running'?'cancel_requested':'submitting';
      await tx.query('UPDATE rundo_runtime_tasks SET cancel_pending=true,state=$4 WHERE '+scope,[...key(who,id),state]);
      if(state==='cancelled')await tx.query("UPDATE rundo_runtime_approvals SET state='withdrawn' WHERE task_id=$1 AND state='pending'",[id]);
      changed=task.state==='running'||task.state==='submitting';
      return this.#get(tx,who,id);
    });
    if(changed)try{this.#wake?.();}catch{/* Same SQL ledger is still scanned. */}
    return result;
  }
}
