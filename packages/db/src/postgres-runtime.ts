import {createHash,randomUUID} from 'node:crypto';
import type {ApprovalDecision,Inbound,Principal,RemoteStatus,RunState} from '@rundo/protocol';
import type {Approval,Task} from './index.ts';
import type {ExecutionRepository} from './execution-port.ts';

type Query={query<T=Record<string,unknown>>(sql:string,parameters?:unknown[]):Promise<{rows:T[]}>};
export type RuntimePostgres=Query&{transaction<T>(body:(tx:Query)=>Promise<T>):Promise<T>};
type Row=Omit<Task,'approval'>&{
  approvalId:string;actionDigest:string;expiresAt:string|number;approvalState:Approval['state'];
};
const invalid=()=>Error('PostgreSQL 任务状态未确认');
const scope='tenant=$1 AND actor=$2 AND id=$3';
const key=(who:Principal,id:string)=>[who.tenant,who.actor,id];
const delay=2000;
export const postgresRuntimeMigration=`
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
CREATE TABLE IF NOT EXISTS rundo_runtime_output (
  task_id text NOT NULL REFERENCES rundo_runtime_tasks(id),seq integer NOT NULL,
  external_id text NOT NULL,message_id text NOT NULL,body text NOT NULL,size integer NOT NULL,
  PRIMARY KEY(task_id,seq)
);
CREATE TABLE IF NOT EXISTS rundo_runtime_approvals (
  id text PRIMARY KEY,task_id text NOT NULL UNIQUE REFERENCES rundo_runtime_tasks(id),
  action_digest text NOT NULL,expires_at bigint NOT NULL,
  state text NOT NULL CHECK(state IN ('pending','approved','rejected','expired','withdrawn'))
);
`;

/** Isolated production repository. It does not create or read any preview tables. */
export class PostgresRuntimeRepository implements ExecutionRepository{
  readonly #db:RuntimePostgres;
  readonly #clock:()=>number;
  constructor(db:RuntimePostgres,clock=Date.now){this.#db=db;this.#clock=clock;}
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
      SELECT t.id,t.tenant,t.actor,t.channel,t.installation,t.thread,t.text,t.driver_id AS "driverId",t.state,
        t.external_id AS "externalId",t.cancel_pending::integer AS "cancelPending",t.summary,
        a.id AS "approvalId",a.action_digest AS "actionDigest",a.expires_at AS "expiresAt",a.state AS "approvalState"
      FROM rundo_runtime_tasks t JOIN rundo_runtime_approvals a ON a.task_id=t.id
      WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3 ${lock?' FOR UPDATE OF t,a':''}`,key(who,id));
    const value=rows[0];
    if(!value)return undefined;
    const {approvalId,actionDigest,expiresAt,approvalState,...task}=value;
    const expires=Number(expiresAt);
    if(!Number.isSafeInteger(expires))throw invalid();
    return {...task,approval:{id:approvalId,action:'start',actionDigest,expiresAt:expires,state:approvalState}} satisfies Task;
  }
  get(who:Principal,id:string){return this.#get(this.#db,who,id);}
  receive(who:Principal,event:Inbound,driverId:string,ttl=900_000){
    if(!Number.isSafeInteger(ttl)||ttl<1||ttl>86_400_000)throw invalid();
    return this.#db.transaction(async tx=>{
      // Take time before row locks consistently across transactions.
      const now=await this.#now(tx),id=randomUUID(),hold=id+'-start';
      const {rows}=await tx.query<{id:string}>(`INSERT INTO rundo_runtime_tasks
        (id,tenant,actor,channel,installation,thread,message_id,text,driver_id,state)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'queued')
        ON CONFLICT(tenant,channel,installation,thread,message_id) DO NOTHING RETURNING id`,
        [id,who.tenant,who.actor,event.channel,event.installation,event.thread,event.messageId,event.text,driverId]);
      if(!rows.length){
        const old=(await tx.query<{id:string;actor:string;text:string;driverId:string}>(`
          SELECT id,actor,text,driver_id AS "driverId" FROM rundo_runtime_tasks
          WHERE tenant=$1 AND channel=$2 AND installation=$3 AND thread=$4 AND message_id=$5`,
          [who.tenant,event.channel,event.installation,event.thread,event.messageId])).rows[0];
        if(!old||old.actor!==who.actor||old.text!==event.text||old.driverId!==driverId)throw invalid();
        const task=await this.#get(tx,who,old.id);
        if(!task)throw invalid();
        return {task,duplicate:true};
      }
      const approvalId=randomUUID();
      const digest=createHash('sha256').update(JSON.stringify([hold,who.tenant,who.actor,driverId,event.text,approvalId])).digest('hex');
      await tx.query("INSERT INTO rundo_runtime_approvals VALUES($1,$2,$3,$4,'pending')",[approvalId,id,digest,now+ttl]);
      const task=await this.#get(tx,who,id);
      if(!task)throw invalid();
      return {task,duplicate:false};
    });
  }
  decideApproval(who:Principal,id:string,input:ApprovalDecision){
    return this.#db.transaction(async tx=>{
      const now=await this.#now(tx),task=await this.#get(tx,who,id,true);
      if(!task)return undefined;
      const gate=task.approval;
      if(!['approve','reject'].includes(input.decision)||gate.id!==input.approvalId||gate.actionDigest!==input.actionDigest)throw invalid();
      const desired=input.decision==='approve'?'approved':'rejected';
      if(gate.state===desired)return task;
      if(task.state!=='queued'||gate.state!=='pending'||gate.expiresAt<=now)throw invalid();
      await tx.query('UPDATE rundo_runtime_approvals SET state=$2 WHERE task_id=$1',[id,desired]);
      if(desired==='rejected')await tx.query("UPDATE rundo_runtime_tasks SET state='cancelled' WHERE "+scope,key(who,id));
      return this.#get(tx,who,id);
    });
  }
  async #expire(tx:Query,who:Principal,id:string){
    await tx.query("UPDATE rundo_runtime_approvals SET state='expired' WHERE task_id=$1",[id]);
    await tx.query("UPDATE rundo_runtime_tasks SET state='cancelled' WHERE "+scope,key(who,id));
  }
  expireApproval(who:Principal,id:string){
    return this.#db.transaction(async tx=>{
      const now=await this.#now(tx),task=await this.#get(tx,who,id,true);
      if(task?.state!=='queued'||task.approval.state!=='pending'||task.approval.expiresAt>now)return false;
      await this.#expire(tx,who,id);return true;
    });
  }
  begin(who:Principal,id:string){
    return this.#db.transaction(async tx=>{
      const now=await this.#now(tx),task=await this.#get(tx,who,id,true);
      if(task?.state!=='queued'||task.cancelPending||task.approval.state!=='approved')return false;
      if(task.approval.expiresAt<=now){await this.#expire(tx,who,id);return false;}
      await tx.query("UPDATE rundo_runtime_tasks SET state='submitting' WHERE "+scope,key(who,id));
      return true;
    });
  }
  due(driverId:string,limit=16,acceptsNewRun=true){
    if(!Number.isSafeInteger(limit)||limit<1||limit>64)throw invalid();
    return this.#db.transaction(async tx=>{
      const now=await this.#now(tx);
      return (await tx.query<Principal&{id:string;starts:number}>(`
        SELECT t.id,t.tenant,t.actor,
          (t.state='queued' AND a.state='approved' AND a.expires_at>$2)::integer AS starts
        FROM rundo_runtime_tasks t JOIN rundo_runtime_approvals a ON a.task_id=t.id
        WHERE t.driver_id=$1 AND (
          (t.state='queued' AND ((a.state='approved' AND ($3 OR a.expires_at<=$2)) OR
            (a.state='pending' AND a.expires_at<=$2))) OR
          (t.state IN ('submitting','running','cancel_requested') AND t.retry_at<=$2)
        ) ORDER BY starts,t.retry_at,t.id LIMIT $4`,[driverId,now,acceptsNewRun,limit])).rows;
    });
  }
  appendOutput(who:Principal,id:string,externalId:string,messageId:string,text:string){
    const valid=(value:string)=>/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value);
    const size=Buffer.byteLength(text);
    if(!valid(externalId)||!valid(messageId)||!size||size>32_000)return Promise.resolve(false);
    return this.#db.transaction(async tx=>{
      const task=await this.#get(tx,who,id,true);
      // The exact attached execution controls which pre-ack chunks can later be seen.
      if(!task||!((task.state==='submitting'&&task.externalId===null)||
        (['running','cancel_requested'].includes(task.state)&&task.externalId===externalId)))return false;
      const {rows}=await tx.query<{cursor:number;bytes:string|number}>(`SELECT COALESCE(MAX(seq),0) AS cursor,
        COALESCE(SUM(size),0) AS bytes FROM rundo_runtime_output WHERE task_id=$1`,[id]);
      const seq=(rows[0]?.cursor??128)+1;
      if(seq>128||Number(rows[0]?.bytes)+size>32_000)return false;
      await tx.query('INSERT INTO rundo_runtime_output VALUES($1,$2,$3,$4,$5,$6)',[id,seq,externalId,messageId,text,size]);
      return true;
    });
  }
  async readOutput(who:Principal,id:string,after:number){
    if(!Number.isSafeInteger(after)||after<0||after>128)throw invalid();
    return (await this.#db.query<{seq:number;messageId:string;text:string}>(`
      SELECT o.seq,o.message_id AS "messageId",o.body AS text FROM rundo_runtime_tasks t
      JOIN rundo_runtime_output o ON o.task_id=t.id AND o.external_id=t.external_id
      WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3 AND o.seq>$4 ORDER BY o.seq LIMIT 32`,[...key(who,id),after])).rows;
  }
  async inbox(who:Principal,driverId:string){
    return (await this.#db.query<{id:string;state:RunState;cancelPending:number;approvalState:Approval['state']}>(`
      SELECT t.id,t.state,t.cancel_pending::integer AS "cancelPending",a.state AS "approvalState"
      FROM rundo_runtime_tasks t JOIN rundo_runtime_approvals a ON t.id=a.task_id
      WHERE t.tenant=$1 AND t.actor=$2 AND t.channel='web' AND t.installation='runtime' AND t.driver_id=$3
      ORDER BY CASE WHEN t.state='queued' AND a.state='pending' THEN 0
        WHEN t.state IN ('queued','submitting','running','cancel_requested') THEN 1 ELSE 2 END,
        a.expires_at DESC,t.id LIMIT 64`,[who.tenant,who.actor,driverId])).rows;
  }
  async sessionTree(who:Principal,id:string){
    const task=await this.get(who,id);
    return task?[{id,parentId:null,depth:0,mode:'direct' as const,state:task.state}]:undefined;
  }
  async attach(who:Principal,id:string,externalId:string){
    await this.#db.query(`UPDATE rundo_runtime_tasks SET external_id=$4,retry_at=0,
      state=CASE WHEN cancel_pending THEN 'cancel_requested' ELSE 'running' END
      WHERE ${scope} AND state='submitting' AND external_id IS NULL`,[...key(who,id),externalId]);
  }
  claimRecoveryProbe(who:Principal,id:string){
    return this.#db.transaction(async tx=>{
      const now=await this.#now(tx);
      const {rows}=await tx.query(`UPDATE rundo_runtime_tasks SET retry_at=$4 WHERE ${scope} AND retry_at<=$5
        AND state IN ('submitting','running','cancel_requested') RETURNING id`,[...key(who,id),now+delay,now]);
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
    if(!['succeeded','failed','cancelled'].includes(result.state))throw invalid();
    await this.#db.query(`UPDATE rundo_runtime_tasks SET state=$5,summary=$6,retry_at=0 WHERE ${scope}
      AND external_id=$4 AND state IN ('running','cancel_requested')`,
    [...key(who,id),externalId,result.state,result.state==='cancelled'?null:result.summary]);
  }
  flagCancel(who:Principal,id:string){
    return this.#db.transaction(async tx=>{
      const task=await this.#get(tx,who,id,true);
      if(!task||!['queued','submitting','running'].includes(task.state))return task;
      const state=task.state==='queued'?'cancelled':task.state==='running'?'cancel_requested':'submitting';
      await tx.query('UPDATE rundo_runtime_tasks SET cancel_pending=true,state=$4 WHERE '+scope,[...key(who,id),state]);
      if(state==='cancelled')await tx.query("UPDATE rundo_runtime_approvals SET state='withdrawn' WHERE task_id=$1 AND state='pending'",[id]);
      return this.#get(tx,who,id);
    });
  }
}
