import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {Principal} from '../../../../packages/protocol/src/index.ts';

type Review={id:string;artifactId:string;taskId:string;state:'pending'|'approved'|'rejected'|'expired';actionDigest:string;expiresAt:number};
const fields='id,artifact_id AS artifactId,task_id AS taskId,state,action_digest AS actionDigest,expires_at AS expiresAt';
const result=(review:Review)=>({review,mockOnly:true as const,applied:false as const});

export class MockDiffReviews {
  private readonly db:DatabaseSync;
  private readonly now:()=>number;
  constructor(db:DatabaseSync,now:()=>number){
    this.db=db;this.now=now;
    db.exec(`CREATE TABLE IF NOT EXISTS mock_diff_reviews(
      id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL UNIQUE REFERENCES mock_artifacts(id),
      task_id TEXT NOT NULL REFERENCES tasks(id), action_digest TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected','expired')),expires_at INTEGER NOT NULL
    ) WITHOUT ROWID;`);
  }
  private tx<T>(action:()=>T){
    this.db.exec('BEGIN IMMEDIATE');
    try{const value=action();this.db.exec('COMMIT');return value;}
    catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  private artifact(who:Principal,taskId:string,artifactId:string){
    return this.db.prepare(`SELECT a.fingerprint FROM mock_artifacts a JOIN tasks t ON t.id=a.task_id
      WHERE a.id=? AND t.id=? AND t.tenant=? AND t.actor=? AND a.name GLOB '*.diff'
        AND t.driver_id='preview-mock' AND NOT EXISTS(SELECT 1 FROM external_sources e WHERE e.task_id=t.id)`)
      .get(artifactId,taskId,who.tenant,who.actor);
  }
  private read(artifactId:string,now:number){
    this.db.prepare("UPDATE mock_diff_reviews SET state='expired' WHERE artifact_id=? AND state='pending' AND expires_at<=?")
      .run(artifactId,now);
    return this.db.prepare('SELECT '+fields+' FROM mock_diff_reviews WHERE artifact_id=?').get(artifactId) as unknown as Review|undefined;
  }
  request(who:Principal,taskId:string,artifactId:string){
    return this.tx(()=>{
      const artifact=this.artifact(who,taskId,artifactId);
      if(!artifact)return undefined;
      const now=this.now(),previous=this.read(artifactId,now);
      if(previous)return result(previous);
      const digest=createHash('sha256').update(JSON.stringify([
        'rundo/mock-diff-review/v1',who.tenant,who.actor,taskId,artifactId,artifact.fingerprint,
      ])).digest('hex');
      const review={id:randomUUID(),artifactId,taskId,actionDigest:digest,state:'pending' as const,expiresAt:now+300_000};
      // Approval is for the immutable artifact, not a live file or a later replacement patch.
      this.db.prepare("INSERT INTO mock_diff_reviews VALUES(?,?,?,?,'pending',?)")
        .run(review.id,artifactId,taskId,digest,review.expiresAt);
      return result(review);
    });
  }
  approved(who:Principal,taskId:string,artifactId:string,id:string,digest:string){
    const artifact=this.artifact(who,taskId,artifactId);
    if(!artifact)return false;
    return Boolean(this.db.prepare(`SELECT 1 FROM mock_diff_reviews
      WHERE id=? AND task_id=? AND artifact_id=? AND action_digest=? AND state='approved' AND expires_at>?`)
      .get(id,taskId,artifactId,digest,this.now()));
  }
  decide(who:Principal,taskId:string,artifactId:string,id:string,digest:string,state:'approved'|'rejected'){
    return this.tx(()=>{
      if(!this.artifact(who,taskId,artifactId))return {outcome:'missing' as const};
      const old=this.read(artifactId,this.now());
      if(!old||old.id!==id)return {outcome:'missing' as const};
      if(old.actionDigest!==digest||(old.state!=='pending'&&old.state!==state))return {outcome:'conflict' as const};
      this.db.prepare("UPDATE mock_diff_reviews SET state=? WHERE id=? AND state='pending'").run(state,id);
      // This ledger has no filesystem or apply operation. Even an approval is a Mock receipt.
      return {outcome:'saved' as const,...result({...old,state})};
    });
  }
}
