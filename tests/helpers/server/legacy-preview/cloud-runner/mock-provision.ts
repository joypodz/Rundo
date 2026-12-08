import type {DatabaseSync} from 'node:sqlite';
import {z} from '../../../../../apps/server/test-dependencies.ts';
import {Principal} from '../../../../../apps/server/test-dependencies.ts';
import {approveHostedPlan,matchesHostedIsolation} from '../../../../../apps/server/src/cloud-runner/policy.ts';
import {mockProvisionLeaseTask,mockTaskCanHoldLease} from './mock-task-binding.ts';

type State='starting'|'ready'|'review';
type Lease={id:string;taskId:string;digest:string;createdAt:number;expiresAt:number;state:string};
type Provision={state:State;resourceId?:string;resourceUntil?:number};
type Options={
  templateId:string;agentId:string;imageDigest:string;actionDigest:string;workspaceId:string;
  mode:'readonly';timeoutMs:number;expiresBy:number;allowInternetAccess:false;
  network:Readonly<{allowPublicTraffic:false}>;
};
type MockTransport=(request:Readonly<Options>,signal:AbortSignal,who:Principal,leaseId:string)=>Promise<unknown>;
const id=z.string().regex(/^fixture_[A-Za-z0-9_-]{3,90}$/);
const reply=z.strictObject({resourceId:id,observation:z.looseObject({
  expiresAt:z.number().int().safe().nonnegative(),
})});
const rejected=()=>new Error('模拟资源启动未获本地授权。');

export function ensureMockHostedProvisionSchema(db:DatabaseSync){
  db.exec(`CREATE TABLE IF NOT EXISTS mock_hosted_provisions(
    lease_id TEXT PRIMARY KEY,
    state TEXT NOT NULL CHECK(state IN ('starting','ready','review')),
    resource_id TEXT,resource_until INTEGER,
    CHECK((state='ready' AND resource_id IS NOT NULL AND resource_until IS NOT NULL) OR
          (state<>'ready' AND resource_id IS NULL AND resource_until IS NULL))
  ) WITHOUT ROWID;`);
}

/** Only a fixed readonly Mock fixture is allowed to supply a transport. No provider SDK, real resources or credentials. */
export class MockHostedProvision {
  private readonly db:DatabaseSync;
  private readonly createFixture:MockTransport;
  private readonly now:()=>number;
  private readonly taskBound:boolean;
  constructor(db:DatabaseSync,createFixture:MockTransport,now=Date.now,taskBound=false){
    this.db=db;this.createFixture=createFixture;this.now=now;this.taskBound=taskBound;
    ensureMockHostedProvisionSchema(db);
  }
  private lease(who:Principal,leaseId:string){
    return this.db.prepare(`SELECT id,task_id AS taskId,digest,state,created_at AS createdAt,expires_at AS expiresAt FROM mock_hosted_leases
      WHERE tenant=? AND actor=? AND id=?`).get(who.tenant,who.actor,leaseId) as unknown as Lease|undefined;
  }
  private read(who:Principal,lease:Lease){
    const row=this.db.prepare('SELECT state,resource_id AS resourceId,resource_until AS resourceUntil FROM mock_hosted_provisions WHERE lease_id=?')
      .get(lease.id) as unknown as Provision|undefined;
    if(!row)return undefined;
    const now=this.now();
    if(lease.state!=='active'||(this.taskBound&&!mockTaskCanHoldLease(this.db,who,lease.taskId,true))||now<lease.createdAt||lease.expiresAt<=now||(row.state==='ready'&&row.resourceUntil!<=now)){
      // A lost launch is never attempted again. A prior ready fixture is also no longer usable.
      this.review(lease.id);
      return {state:'review' as const};
    }
    return row.state==='ready'?{state:row.state,resourceId:row.resourceId}:{state:row.state};
  }
  private review(leaseId:string){
    this.db.prepare("UPDATE mock_hosted_provisions SET state='review',resource_id=NULL,resource_until=NULL WHERE lease_id=? AND state<>'review'")
      .run(leaseId);
  }
  observe(rawWho:unknown,leaseId:string){
    const who=Principal.parse(rawWho),lease=this.lease(who,leaseId);
    return lease?this.read(who,lease):undefined;
  }
  async provision(rawWho:unknown,leaseId:string,intent:unknown,policy:unknown,decision:unknown){
    const who=Principal.parse(rawWho),startedAt=this.now(),plan=approveHostedPlan(intent,policy,decision,startedAt);
    if(plan.mode!=='readonly')throw rejected();
    const lease=this.lease(who,leaseId);
    if(!lease||lease.digest!==plan.actionDigest)throw rejected();
    const prior=this.read(who,lease);
    if(prior)return prior;
    const timeoutMs=Math.min(plan.seconds*1000,lease.expiresAt-startedAt);
    if(lease.state!=='active'||startedAt<lease.createdAt||timeoutMs<1000||
      (this.taskBound&&!mockTaskCanHoldLease(this.db,who,lease.taskId,true)))throw rejected();
    // Persist the outbound intent before any I/O. No replay is assumed safe for an ambiguous create.
    const binding=this.taskBound?mockProvisionLeaseTask:'';
    const claimed=this.db.prepare(`INSERT INTO mock_hosted_provisions(lease_id,state)
      SELECT l.id,'starting' FROM mock_hosted_leases l WHERE l.id=? AND l.state='active' AND l.expires_at>? AND l.digest=?
        ${binding} ON CONFLICT(lease_id) DO NOTHING`).run(lease.id,startedAt+999,plan.actionDigest);
    if(claimed.changes!==1)return this.read(who,this.lease(who,leaseId)??lease);
    const signal=AbortSignal.timeout(Math.min(timeoutMs,3000));
    try{
      const interrupted=new Promise<never>((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
      const proof=reply.safeParse(await Promise.race([this.createFixture(Object.freeze({
        templateId:plan.templateId,agentId:plan.agentId,imageDigest:plan.imageDigest,actionDigest:plan.actionDigest,workspaceId:plan.workspaceId,
        mode:'readonly',timeoutMs,expiresBy:startedAt+timeoutMs,allowInternetAccess:false,network:Object.freeze({allowPublicTraffic:false}),
      }),signal,who,lease.id),interrupted]));
      signal.throwIfAborted();
      const current=this.lease(who,leaseId),now=this.now();
      if(proof.success&&current?.state==='active'&&current.expiresAt>now&&
        matchesHostedIsolation(plan,proof.data.observation,startedAt,now)&&
        proof.data.observation.expiresAt<=lease.expiresAt){
        this.db.prepare(`UPDATE mock_hosted_provisions SET state='ready',resource_id=?,resource_until=?
          WHERE lease_id=? AND state='starting' AND EXISTS (
            SELECT 1 FROM mock_hosted_leases l WHERE l.id=? AND l.state='active' AND l.expires_at>? AND l.digest=? ${binding}
          )`).run(proof.data.resourceId,proof.data.observation.expiresAt,leaseId,leaseId,now,plan.actionDigest);
        return this.read(who,this.lease(who,leaseId)??current);
      }
    }catch{/* A timeout, bad response or transport error does not authorize another create. */}
    this.review(leaseId);
    return {state:'review' as const};
  }
}
