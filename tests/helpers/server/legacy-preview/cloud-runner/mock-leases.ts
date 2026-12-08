import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {Principal} from '../../../../../apps/server/test-dependencies.ts';
import type {SandboxProvider} from '../../../../../apps/server/test-dependencies.ts';
import {checkMockSandbox} from './mock-sandbox-preflight.ts';
import {approveHostedPlan} from '../../../../../apps/server/src/cloud-runner/policy.ts';
import {ensureMockHostedProvisionSchema,MockHostedProvision} from './mock-provision.ts';
import {mockActiveTask,mockProvisionLeaseTask,mockTaskCanHoldLease} from './mock-task-binding.ts';
import {MockTemplateCache} from './mock-template-cache.ts';

const deny=()=>Error('模拟沙盒许可无法领取或核对');
export const maxMockDailyCredits=1_000;
const dayMs=86_400_000;
export class MockBudgetConflict extends Error{}
type Lease={
  id:string;taskId:string;workspaceId:string;digest:string;state:'active'|'released'|'expired';
  createdAt:number;expiresAt:number;reservedCredits:number;
};
type Handoff={id:string;state:'pending'|'held'|'resumed';revision:number;expiresAt:number};
export type MockHandoffAttention={id:string;taskId:string;leaseId:string;state:"pending"|"held";revision:number};
const fields='id,task_id AS taskId,workspace_id AS workspaceId,digest,state,created_at AS createdAt,expires_at AS expiresAt,reserved_credits AS reservedCredits';
const view=(lease:Lease)=>({
  id:lease.id,taskId:lease.taskId,workspaceId:lease.workspaceId,state:lease.state,expiresAt:lease.expiresAt,
  reservedCredits:lease.reservedCredits,mockOnly:true as const,
});

/** Durable synthetic allocation reservations. No provider, credentials or OS sandbox. */
export class MockHostedLeases {
  private readonly db:DatabaseSync;
  private readonly now:()=>number;
  private readonly taskBound:boolean;
  private readonly sandbox:SandboxProvider;
  constructor(db:DatabaseSync,sandbox:SandboxProvider,now=Date.now,taskBound=false){
    this.db=db;this.now=now;this.taskBound=taskBound;
    // Only the isolated preview harness supplies the inert transport.
    if(sandbox.providerName!=='mock')throw deny();
    this.sandbox=sandbox;
    db.exec(`CREATE TABLE IF NOT EXISTS mock_hosted_leases (
      id TEXT PRIMARY KEY,tenant TEXT NOT NULL,actor TEXT NOT NULL,task_id TEXT NOT NULL,workspace_id TEXT NOT NULL,
      digest TEXT NOT NULL,reserved_credits INTEGER NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('active','released','expired')),
      UNIQUE(tenant,actor,task_id),CHECK(expires_at>created_at)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS mock_hosted_lease_due ON mock_hosted_leases(expires_at) WHERE state='active';
    CREATE TABLE IF NOT EXISTS mock_hosted_browser_handoffs (
      lease_id TEXT PRIMARY KEY REFERENCES mock_hosted_leases(id),id TEXT NOT NULL UNIQUE,
      state TEXT NOT NULL CHECK(state IN ('pending','held','resumed')),
      revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 3),expires_at INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS mock_hosted_budget_limits (
      tenant TEXT NOT NULL,actor TEXT NOT NULL,daily_limit INTEGER NOT NULL CHECK(daily_limit BETWEEN 0 AND 1000),
      PRIMARY KEY(tenant,actor)
    ) WITHOUT ROWID;`);
    ensureMockHostedProvisionSchema(db);
  }
  fixedProvision(){
    // The route is always wired to this inert fixture, never a vendor transport.
    const cache=new MockTemplateCache(this.db);
    return new MockHostedProvision(this.db,async (request,signal,who,leaseId)=>{
      cache.resolve(who,{templateId:request.templateId,agentId:request.agentId,imageDigest:request.imageDigest,
        mode:request.mode,network:'none',credentials:'none'});
      await checkMockSandbox(this.sandbox,who,leaseId,request.expiresBy,signal,this.now);
      // Persist the rehearsal receipt, never the expired in-memory fixture's handle.
      return {resourceId:'fixture_'+randomUUID(),
        observation:{actionDigest:request.actionDigest,workspaceId:request.workspaceId,imageDigest:request.imageDigest,
          mode:request.mode,network:'none',credentials:'none',snapshot:'none',expiresAt:request.expiresBy}};
    },this.now,this.taskBound);
  }
  private clock(){
    const now=this.now();
    if(!Number.isSafeInteger(now)||now<0||now>Number.MAX_SAFE_INTEGER-900_000)throw deny();
    return now;
  }
  private transaction<T>(fn:()=>T){
    this.db.exec('BEGIN IMMEDIATE');
    try{const result=fn();this.db.exec('COMMIT');return result;}
    catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  private expireOwner(who:Principal,now:number){
    this.db.prepare(`UPDATE mock_hosted_leases SET state='expired' WHERE tenant=? AND actor=? AND state='active' AND expires_at<=?`)
      .run(who.tenant,who.actor,now);
  }
  private lookup(who:Principal,id:string){
    return this.db.prepare(`SELECT ${fields} FROM mock_hosted_leases WHERE tenant=? AND actor=? AND id=?`)
      .get(who.tenant,who.actor,id) as unknown as Lease|undefined;
  }
  private budgetStatus(who:Principal,now:number){
    // Synthetic usage is attributed to the reservation's UTC day. A persisted
    // launch intent counts even when its outcome is ambiguous.
    const start=Math.floor(now/dayMs)*dayMs,end=start+dayMs;
    const limit=this.db.prepare('SELECT daily_limit AS dailyLimit FROM mock_hosted_budget_limits WHERE tenant=? AND actor=?')
      .get(who.tenant,who.actor)?.dailyLimit;
    const counters=this.db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN p.lease_id IS NOT NULL THEN l.reserved_credits ELSE 0 END),0) AS used,
      COALESCE(SUM(CASE WHEN p.lease_id IS NULL AND l.state='active' AND l.expires_at>? THEN l.reserved_credits ELSE 0 END),0) AS held
      FROM mock_hosted_leases l LEFT JOIN mock_hosted_provisions p ON p.lease_id=l.id
      WHERE l.tenant=? AND l.actor=? AND l.created_at>=? AND l.created_at<? AND l.created_at<=?`)
      .get(now,who.tenant,who.actor,start,end,now);
    const dailyLimit=typeof limit==='number'?limit:null,used=Number(counters?.used),held=Number(counters?.held);
    return {mockOnly:true as const,unit:'mock-credit' as const,timeZone:'UTC' as const,dayStart:start,dailyLimit,used,held,
      remaining:dailyLimit===null?null:Math.max(0,dailyLimit-used-held)};
  }
  budget(who:Principal){return this.budgetStatus(Principal.parse(who),this.clock());}
  setBudget(who:Principal,expected:number|null,limit:number|null){
    const actor=Principal.parse(who),now=this.clock();
    const valid=(value:number|null)=>value===null||Number.isSafeInteger(value)&&value>=0&&value<=maxMockDailyCredits;
    if(!valid(expected)||!valid(limit))throw new MockBudgetConflict('无效的模拟额度');
    return this.transaction(()=>{
      const current=this.budgetStatus(actor,now).dailyLimit;
      if(current!==expected&&current!==limit)throw new MockBudgetConflict('模拟额度已变更');
      if(limit===null)this.db.prepare('DELETE FROM mock_hosted_budget_limits WHERE tenant=? AND actor=?').run(actor.tenant,actor.actor);
      else this.db.prepare(`INSERT INTO mock_hosted_budget_limits VALUES(?,?,?)
        ON CONFLICT(tenant,actor) DO UPDATE SET daily_limit=excluded.daily_limit`).run(actor.tenant,actor.actor,limit);
      return this.budgetStatus(actor,now);
    });
  }
  acquire(who:Principal,intent:unknown,policy:unknown,decision:unknown){
    const actor=Principal.parse(who),now=this.clock();
    const requested=intent&&typeof intent==='object'&&'principal' in intent?Principal.safeParse(intent.principal):undefined;
    if(!requested?.success||requested.data.tenant!==actor.tenant||requested.data.actor!==actor.actor)throw deny();
    const plan=approveHostedPlan(intent,policy,decision,now);
    return this.transaction(()=>{
      this.expireOwner(actor,now);
      if(this.taskBound&&!mockTaskCanHoldLease(this.db,actor,plan.taskId))throw deny();
      const prev=this.db.prepare(`SELECT ${fields} FROM mock_hosted_leases WHERE tenant=? AND actor=? AND task_id=?`)
        .get(actor.tenant,actor.actor,plan.taskId) as unknown as Lease|undefined;
      // Retry may recover a committed receipt, but cannot reopen an expired or
      // released allocation or repurpose a task's existing reservation.
      if(prev){
        if(prev.digest!==plan.actionDigest||now<prev.createdAt)throw deny();
        return {...view(prev),duplicate:true};
      }
      const count=this.db.prepare(`SELECT count(*) AS total,COALESCE(sum(state='active'),0) AS active
        FROM mock_hosted_leases WHERE tenant=? AND actor=?`).get(actor.tenant,actor.actor);
      if(Number(count?.active)>=2||Number(count?.total)>=32)throw deny();
      const budget=this.budgetStatus(actor,now);
      if(budget.dailyLimit!==null&&budget.used+budget.held+plan.reservedCredits>budget.dailyLimit)
        throw new MockBudgetConflict('已达今日模拟额度');
      const id=randomUUID(),expiresAt=now+plan.seconds*1000;
      this.db.prepare("INSERT INTO mock_hosted_leases VALUES(?,?,?,?,?,?,?,?,?,'active')")
        .run(id,actor.tenant,actor.actor,plan.taskId,plan.workspaceId,plan.actionDigest,plan.reservedCredits,now,expiresAt);
      return {...view(this.lookup(actor,id)!),duplicate:false};
    });
  }
  observe(who:Principal,id:string){
    const now=this.clock();
    return this.transaction(()=>{
      this.expireOwner(who,now);
      let record=this.lookup(who,id);
      if(this.taskBound&&record?.state==='active'&&!mockTaskCanHoldLease(this.db,who,record.taskId)){
        this.db.prepare("UPDATE mock_hosted_leases SET state='released' WHERE id=? AND state='active'").run(record.id);
        record=this.lookup(who,id);
      }
      return record&&now>=record.createdAt?view(record):undefined;
    });
  }
  release(who:Principal,id:string){
    const now=this.clock();
    return this.transaction(()=>{
      this.expireOwner(who,now);
      const record=this.lookup(who,id);
      if(!record||now<record.createdAt)return undefined;
      this.db.prepare("UPDATE mock_hosted_leases SET state='released' WHERE id=? AND state='active'").run(record.id);
      return view(this.lookup(who,id)!);
    });
  }
  private handoffData(who:Principal,id:string,now:number){
    if(!this.taskBound)return;
    const lease=this.lookup(who,id);
    if(!lease||now<lease.createdAt)return;
    const row=this.db.prepare('SELECT id,state,revision,expires_at AS expiresAt FROM mock_hosted_browser_handoffs WHERE lease_id=?')
      .get(id) as Handoff|undefined;
    const active=lease.state==='active'&&lease.expiresAt>now&&mockTaskCanHoldLease(this.db,who,lease.taskId,true);
    const end=active?this.db.prepare("SELECT resource_until AS until FROM mock_hosted_provisions WHERE lease_id=? AND state='ready'")
      .get(id)?.until:undefined;
    const expiresAt=typeof end==='number'?Math.min(end,lease.expiresAt):0;
    return {row,expiresAt,live:expiresAt>now};
  }
  private handoffView(row:Handoff,live:boolean){
    return {id:row.id,state:live?row.state:'ended' as const,revision:row.revision,expiresAt:row.expiresAt,
      mockOnly:true as const,browserOpened:false as const,credentialsAccepted:false as const};
  }
  pendingMockBrowserHandoffs(who:Principal):MockHandoffAttention[]{
    if(!this.taskBound)return [];
    const now=this.clock();
    // Read only actionable metadata; use the same task and approval predicate as opening the card.
    return this.db.prepare(`SELECT h.id,l.task_id AS taskId,l.id AS leaseId,h.state,h.revision
      FROM mock_hosted_leases l JOIN mock_hosted_browser_handoffs h ON h.lease_id=l.id
      JOIN mock_hosted_provisions p ON p.lease_id=l.id
      WHERE l.tenant=? AND l.actor=? AND l.state='active' AND l.created_at<=? AND l.expires_at>?
        AND p.state='ready' AND p.resource_until>? AND h.expires_at>?
        AND h.state IN ('pending','held') ${mockProvisionLeaseTask}
      ORDER BY h.expires_at,h.id LIMIT 10`).all(who.tenant,who.actor,now,now,now,now) as unknown as MockHandoffAttention[];
  }
  mockBrowserHandoff(who:Principal,id:string){
    const z=this.handoffData(who,id,this.clock());
    return z?.row?this.handoffView(z.row,z.live):undefined;
  }
  beginMockBrowserHandoff(who:Principal,id:string){
    return this.transaction(()=>{
      const data=this.handoffData(who,id,this.clock());
      if(!data?.live)throw deny();
      if(data.row)return this.handoffView(data.row,true);
      const row:Handoff={id:randomUUID(),state:'pending',revision:1,expiresAt:data.expiresAt};
      this.db.prepare('INSERT INTO mock_hosted_browser_handoffs VALUES(?,?,?,?,?)')
        .run(id,row.id,row.state,row.revision,row.expiresAt);
      return this.handoffView(row,true);
    });
  }
  decideMockBrowserHandoff(who:Principal,id:string,input:{handoffId:string;revision:number;action:'claim'|'resume'}){
    return this.transaction(()=>{
      const data=this.handoffData(who,id,this.clock()),row=data?.row;
      if(!row||row.id!==input.handoffId)return undefined;
      if(!data.live)throw deny();
      const target=input.action==='claim'?'held':'resumed';
      if(row.state===target&&input.revision===row.revision-1)return this.handoffView(row,true);
      if(input.revision!==row.revision||row.state!==(input.action==='claim'?'pending':'held'))throw deny();
      row.state=target;row.revision++;
      this.db.prepare('UPDATE mock_hosted_browser_handoffs SET state=?,revision=? WHERE lease_id=?')
        .run(row.state,row.revision,id);
      return this.handoffView(row,true);
    });
  }
  reap(){
    const now=this.clock();
    if(this.taskBound){
      // Remove authority even if an operator never polls the resource after cancellation.
      this.db.prepare(`UPDATE mock_hosted_leases SET state='released' WHERE id IN (
        SELECT l.id FROM mock_hosted_leases l WHERE l.state='active' AND NOT EXISTS (
          SELECT 1 FROM tasks t WHERE t.id=l.task_id AND t.tenant=l.tenant AND t.actor=l.actor
          AND ${mockActiveTask}
        ) ORDER BY l.expires_at LIMIT 25)`).run();
    }
    return this.db.prepare(`UPDATE mock_hosted_leases SET state='expired'
      WHERE id IN(SELECT id FROM mock_hosted_leases WHERE state='active' AND expires_at<=? ORDER BY expires_at LIMIT 25)`)
      .run(now).changes;
  }
}
