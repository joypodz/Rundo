import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {assessMockWorkspaceRisk,MockWorkspaceRiskRequest,type Principal} from '../../protocol/preview.ts';

type Review={id:string;taskId:string;digest:string;reason:string;state:'pending'|'acknowledged'|'rejected'|'expired';expiresAt:number};
const columns='id,task_id AS taskId,digest,reason,state,expires_at AS expiresAt';
const duration=120_000;
const view=(row:Review)=>({...row,mockOnly:true as const,executionAuthorized:false as const});
export class MockRiskReviews {
  private readonly db:DatabaseSync;
  private readonly now:()=>number;
  constructor(db:DatabaseSync,now:()=>number){
    this.db=db;this.now=now;
    db.exec(`CREATE TABLE IF NOT EXISTS mock_risk_reviews(
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
      request_id TEXT NOT NULL, digest TEXT NOT NULL, reason TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending','acknowledged','rejected','expired')),
      expires_at INTEGER NOT NULL, UNIQUE(task_id,request_id)
    ) WITHOUT ROWID;`);
  }
  private write<T>(operation:()=>T){
    this.db.exec('BEGIN IMMEDIATE');
    try{const result=operation();this.db.exec('COMMIT');return result;}
    catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  private scoped(who:Principal,taskId:string){
    return Boolean(this.db.prepare(`SELECT 1 FROM tasks t WHERE t.id=? AND t.tenant=? AND t.actor=?
      AND t.driver_id='preview-mock' AND t.channel IN ('cli','web','vscode') AND NOT EXISTS(SELECT 1 FROM external_sources s WHERE s.task_id=t.id)`)
      .get(taskId,who.tenant,who.actor));
  }
  private expire(taskId:string,now:number){
    this.db.prepare("UPDATE mock_risk_reviews SET state='expired' WHERE task_id=? AND state='pending' AND expires_at<=?")
      .run(taskId,now);
  }
  list(who:Principal,taskId:string){
    return this.write(()=>{
      if(!this.scoped(who,taskId))return undefined;
      this.expire(taskId,this.now());
      const rows=this.db.prepare('SELECT '+columns+' FROM mock_risk_reviews WHERE task_id=? ORDER BY id LIMIT 16')
        .all(taskId) as unknown as Review[];
      return rows.map(view);
    });
  }
  open(who:Principal,taskId:string,requestId:string,action:unknown){
    const parsed=MockWorkspaceRiskRequest.parse(action),risk=assessMockWorkspaceRisk(parsed);
    if(!risk.requiresReview)return {outcome:'not-required' as const};
    const digest=createHash('sha256').update(JSON.stringify(['rundo/mock-risk/v1',who.tenant,who.actor,taskId,parsed])).digest('hex');
    return this.write(()=>{
      if(!this.scoped(who,taskId))return {outcome:'missing' as const};
      const now=this.now();
      this.expire(taskId,now);
      const prior=this.db.prepare('SELECT '+columns+' FROM mock_risk_reviews WHERE task_id=? AND request_id=?')
        .get(taskId,requestId) as unknown as Review|undefined;
      if(prior)return prior.digest===digest?{outcome:'known' as const,review:view(prior)}:{outcome:'conflict' as const};
      const count=this.db.prepare('SELECT count(*) AS count FROM mock_risk_reviews WHERE task_id=?').get(taskId);
      if(Number(count?.count)>=16)return {outcome:'conflict' as const};
      const row={id:randomUUID(),taskId,digest,reason:risk.reason,state:'pending' as const,expiresAt:now+duration};
      // Store only the digest and rule label, never a raw path, prompt, command or its arguments.
      this.db.prepare("INSERT INTO mock_risk_reviews VALUES(?,?,?,?,?,'pending',?)")
        .run(row.id,taskId,requestId,digest,row.reason,row.expiresAt);
      return {outcome:'created' as const,review:view(row)};
    });
  }
  decide(who:Principal,taskId:string,id:string,digest:string,state:'acknowledged'|'rejected'){
    return this.write(()=>{
      if(!this.scoped(who,taskId))return {outcome:'missing' as const};
      const now=this.now();
      this.expire(taskId,now);
      const row=this.db.prepare('SELECT '+columns+' FROM mock_risk_reviews WHERE task_id=? AND id=?')
        .get(taskId,id) as unknown as Review|undefined;
      if(!row)return {outcome:'missing' as const};
      if(row.digest!==digest||(row.state!=='pending'&&row.state!==state))return {outcome:'conflict' as const};
      this.db.prepare("UPDATE mock_risk_reviews SET state=? WHERE id=? AND state='pending' AND expires_at>?")
        .run(state,id,now);
      return {outcome:'saved' as const,review:view({...row,state})};
    });
  }
}
