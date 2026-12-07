import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {Principal} from '@rundo/protocol';
import {approveHostedPlan} from './policy.ts';
import {MockHostedProvision} from './mock-provision.ts';
import {mockActiveTask,mockTaskCanHoldLease} from './mock-task-binding.ts';
import {MockTemplateCache} from './mock-template-cache.ts';

const deny=()=>Error('模拟沙盒许可无法领取或核对');
type Lease={
  id:string;taskId:string;workspaceId:string;digest:string;state:'active'|'released'|'expired';
  createdAt:number;expiresAt:number;reservedCredits:number;
};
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
  constructor(db:DatabaseSync,now=Date.now,taskBound=false){
    this.db=db;this.now=now;this.taskBound=taskBound;
    db.exec(`CREATE TABLE IF NOT EXISTS mock_hosted_leases (
      id TEXT PRIMARY KEY,tenant TEXT NOT NULL,actor TEXT NOT NULL,task_id TEXT NOT NULL,workspace_id TEXT NOT NULL,
      digest TEXT NOT NULL,reserved_credits INTEGER NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('active','released','expired')),
      UNIQUE(tenant,actor,task_id),CHECK(expires_at>created_at)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS mock_hosted_lease_due ON mock_hosted_leases(expires_at) WHERE state='active';`);
  }
  fixedProvision(){
    // The route is always wired to this inert fixture, never a vendor transport.
    const cache=new MockTemplateCache(this.db);
    return new MockHostedProvision(this.db,async (request,_signal,who)=>{
      cache.resolve(who,{templateId:request.templateId,agentId:request.agentId,imageDigest:request.imageDigest,
        mode:request.mode,network:'none',credentials:'none'});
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
