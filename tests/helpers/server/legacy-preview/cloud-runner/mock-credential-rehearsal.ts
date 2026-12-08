import {randomBytes,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {Principal} from '../../../../../apps/server/test-dependencies.ts';
import {MockCredentialEnvelope} from './mock-secret.ts';
import type {HostedPlan} from '../../../../../apps/server/src/cloud-runner/policy.ts';
import {mockTaskCanHoldLease} from './mock-task-binding.ts';

type State='sealed'|'consuming'|'verified'|'review'|'expired';
type Row={id:string;taskId:string;workspaceId:string;digest:string;issuedAt:number;expiresAt:number;state:State;envelope:string|null};
const fields='id,task_id AS taskId,workspace_id AS workspaceId,digest,issued_at AS issuedAt,expires_at AS expiresAt,state,envelope';
const publicState=(row:Row)=>({state:row.state,expiresAt:row.expiresAt,mockOnly:true as const,providerStarted:false as const});
const blocked=()=>Error('模拟凭据演练不在有效预约范围。');

/** Durable one-shot demonstration for a generated fixture, never a real key injection or provider API. */
export class MockCredentialRehearsal {
  private readonly db:DatabaseSync;
  private readonly key:Buffer;
  private readonly now:()=>number;
  private readonly taskBound:boolean;
  constructor(db:DatabaseSync,key:Buffer,now=Date.now,taskBound=false){
    if(key.length!==32)throw blocked();
    this.db=db;this.key=Buffer.from(key);this.now=now;this.taskBound=taskBound;
    db.exec(`CREATE TABLE IF NOT EXISTS mock_credential_rehearsals (
      lease_id TEXT PRIMARY KEY REFERENCES mock_hosted_leases(id),
      tenant TEXT NOT NULL, actor TEXT NOT NULL,id TEXT NOT NULL UNIQUE,
      task_id TEXT NOT NULL,workspace_id TEXT NOT NULL,digest TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('sealed','consuming','verified','review','expired')),
      issued_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,envelope TEXT,
      CHECK((state='sealed')=(envelope IS NOT NULL))
    ) WITHOUT ROWID;`);
  }
  close(){this.key.fill(0);}
  reap(){
    const now=this.now();
    return this.db.prepare(`UPDATE mock_credential_rehearsals SET state=CASE WHEN state='sealed' THEN 'expired' ELSE 'review' END,envelope=NULL
      WHERE id IN (SELECT r.id FROM mock_credential_rehearsals r JOIN mock_hosted_leases l ON l.id=r.lease_id
        WHERE r.state IN ('sealed','consuming') AND (r.expires_at<=? OR l.state<>'active' OR l.expires_at<=?)
        ORDER BY r.expires_at LIMIT 25)`).run(now,now).changes;
  }
  private lease(who:Principal,id:string,plan:HostedPlan,now:number){
    if(this.taskBound&&!mockTaskCanHoldLease(this.db,who,plan.taskId,true))return;
    const row=this.db.prepare(`SELECT expires_at AS expiresAt FROM mock_hosted_leases
      WHERE id=? AND tenant=? AND actor=? AND task_id=? AND workspace_id=? AND digest=? AND state='active' AND expires_at>?`)
      .get(id,who.tenant,who.actor,plan.taskId,plan.workspaceId,plan.actionDigest,now);
    return row?Number(row.expiresAt):undefined;
  }
  private tx<T>(work:()=>T){
    this.db.exec('BEGIN IMMEDIATE');
    try{const result=work();this.db.exec('COMMIT');return result;}
    catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  private get(who:Principal,id:string){
    return this.db.prepare('SELECT '+fields+' FROM mock_credential_rehearsals WHERE lease_id=? AND tenant=? AND actor=?')
      .get(id,who.tenant,who.actor) as unknown as Row|undefined;
  }
  private expire(id:string){
    this.db.prepare("UPDATE mock_credential_rehearsals SET state='expired',envelope=NULL WHERE id=? AND state='sealed'").run(id);
  }
  private permit(who:Principal,row:Row){
    return {id:row.id,principal:who,workspaceId:row.workspaceId,taskId:row.taskId,actionDigest:row.digest,
      issuedAt:row.issuedAt,expiresAt:row.expiresAt};
  }
  prepare(who:Principal,id:string,plan:HostedPlan){
    return this.tx(()=>{
      const now=this.now(),deadline=this.lease(who,id,plan,now);
      if(!deadline||plan.mode!=='readonly'||plan.credentials!=='none')throw blocked();
      const existing=this.get(who,id);
      if(existing){
        if(existing.expiresAt<=now)this.expire(existing.id);
        return publicState(this.get(who,id)!);
      }
      const row:Row={id:randomUUID(),taskId:plan.taskId,workspaceId:plan.workspaceId,digest:plan.actionDigest,
        issuedAt:now,expiresAt:Math.min(deadline,now+30_000),state:'sealed',envelope:null};
      const generated=Buffer.from('rundo-fixture-'+randomBytes(16).toString('hex'));
      const crypt=new MockCredentialEnvelope('fixture-hosted',this.key,this.now);
      try{
        const envelope=crypt.seal(this.permit(who,row),generated);
        this.db.prepare("INSERT INTO mock_credential_rehearsals VALUES(?,?,?,?,?,?,?,'sealed',?,?,?)")
          .run(id,who.tenant,who.actor,row.id,row.taskId,row.workspaceId,row.digest,row.issuedAt,row.expiresAt,JSON.stringify(envelope));
      }finally{generated.fill(0);crypt.close();}
      return publicState(row);
    });
  }
  async consume(who:Principal,id:string,plan:HostedPlan){
    const safely=this.tx(()=>{
      const now=this.now();
      if(!this.lease(who,id,plan,now))return;
      const row=this.get(who,id);
      if(!row||row.digest!==plan.actionDigest)return;
      if(row.expiresAt<=now){this.expire(row.id);return;}
      if(row.state!=='sealed'||!row.envelope)return;
      // Claim first and clear the ciphertext in the logical row. A crash or
      // ambiguous verification must not permit another read of these fixture bytes.
      this.db.prepare("UPDATE mock_credential_rehearsals SET state='consuming',envelope=NULL WHERE id=? AND state='sealed'")
        .run(row.id);
      return row;
    });
    if(!safely)throw blocked();
    const crypt=new MockCredentialEnvelope('fixture-hosted',this.key,this.now);
    let state:State='review';
    try{
      await crypt.use(JSON.parse(safely.envelope!),this.permit(who,safely),payload=>{
        if(payload.length!==46)throw blocked();
        // Fixed fixture inspects only its length. Nothing is delivered elsewhere.
      });
      if(this.lease(who,id,plan,this.now()))state='verified';
    }catch{/* Review is a token-free outcome. Never replay. */}
    finally{crypt.close();}
    this.db.prepare("UPDATE mock_credential_rehearsals SET state=? WHERE id=? AND state='consuming'")
      .run(state,safely.id);
    return publicState({...safely,state});
  }
}
