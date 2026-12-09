import type {Principal} from '@rundo/protocol';
import type {RuntimePostgres} from '../runtime/postgres.ts';
import {deviceReadiness,taskReadiness,readinessMigration,readinessTasks,readinessTicket,readinessTicketMs,type ReadinessRow,summarizeTunnelTask,tunnelCommands as commands,tunnelDigest as digest,tunnelEvents as events,tunnelFailure as failure,
  tunnelLeaseWindowMs as windowMs,tunnelSecret as secret,tunnelSlug as slug,tunnelValidSequence as validSeq,
  type TunnelScope,type TunnelCommand,type TunnelEvent,type TunnelIntent,type TunnelStore,type TunnelTaskMetadata} from './contract.ts';

export const postgresTunnelMigration=`
  CREATE TABLE IF NOT EXISTS tunnel_clock(key int PRIMARY KEY CHECK(key=1),watermark bigint NOT NULL);
  INSERT INTO tunnel_clock VALUES(1,0) ON CONFLICT DO NOTHING;
  CREATE TABLE IF NOT EXISTS tunnel_leases(
    node text NOT NULL,lease text NOT NULL,token_hash text UNIQUE NOT NULL,expires bigint NOT NULL,revoked int NOT NULL DEFAULT 0,
    tenant text,actor text,last_seen bigint,PRIMARY KEY(node,lease)
  );
  CREATE TABLE IF NOT EXISTS tunnel_commands(
    node text NOT NULL,lease text NOT NULL,seq int NOT NULL,kind text NOT NULL,task text NOT NULL,request_id text,
    PRIMARY KEY(node,lease,seq),UNIQUE(node,lease,request_id)
  );
  CREATE INDEX IF NOT EXISTS tunnel_tasks_by_lease ON tunnel_commands(node,lease,task);
  CREATE TABLE IF NOT EXISTS tunnel_events(
    node text NOT NULL,lease text NOT NULL,seq int NOT NULL,kind text NOT NULL,task text NOT NULL,
    PRIMARY KEY(node,lease,seq)
  );
  ${readinessMigration}`;

type Tx=Parameters<Parameters<RuntimePostgres['transaction']>[0]>[0];
type LeaseRow={node:string;lease:string;tenant:string|null;actor:string|null;expires:string|number;last_seen:string|number|null};
function scopeKey(scope:TunnelScope){
  if(!slug(scope.nodeId)||!slug(scope.leaseId))throw failure();
  return [scope.nodeId,scope.leaseId];
}
const owned=(row:LeaseRow,who?:Principal)=>!who||row.tenant===who.tenant&&row.actor===who.actor;

/** Short transactions serialize the clock and all mutations, including across process replicas. */
export class PostgresTunnelStore implements TunnelStore{
  readonly #db:RuntimePostgres;
  readonly #now:()=>number;
  constructor(db:RuntimePostgres,now:()=>number=Date.now){this.#db=db;this.#now=now;}
  #tx<T>(body:(tx:Tx,now:number)=>Promise<T>){
    return this.#db.transaction(async tx=>{
      const now=this.#now();
      if(!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(now+windowMs))throw failure();
      // The singleton lock also fences node uniqueness and event sequences without in-process state.
      const row=(await tx.query<{watermark:string|number}>(
        'SELECT watermark FROM tunnel_clock WHERE key=1 FOR UPDATE')).rows[0];
      const seen=Number(row?.watermark);
      if(!Number.isSafeInteger(seen)||seen<0||!Number.isSafeInteger(seen+windowMs))throw failure();
      if(now>seen)await tx.query('UPDATE tunnel_clock SET watermark=$1 WHERE key=1',[now]);
      return body(tx,Math.max(seen,now));
    });
  }
  async #purge(tx:Tx,now:number){
    const dead=(await tx.query<Pick<LeaseRow,'node'|'lease'>>(
      'UPDATE tunnel_leases l SET revoked=2,last_seen=NULL FROM (SELECT node,lease FROM tunnel_leases WHERE expires<=$1 AND revoked<>2 ORDER BY expires,node,lease LIMIT 16) d WHERE l.node=d.node AND l.lease=d.lease RETURNING l.node,l.lease',[now])).rows;
    for(const {node,lease} of dead){
      await tx.query('DELETE FROM tunnel_events WHERE node=$1 AND lease=$2',[node,lease]);
      await tx.query('DELETE FROM tunnel_commands WHERE node=$1 AND lease=$2',[node,lease]);
      await tx.query('DELETE FROM tunnel_readiness WHERE node=$1 AND lease=$2',[node,lease]);
    }
    // Expired token hashes are retained and cannot be assigned to another lease.
  }
  #active(tx:Tx,scope:TunnelScope,now:number){
    return tx.query<LeaseRow>('SELECT node,lease,tenant,actor,expires,last_seen FROM tunnel_leases WHERE node=$1 AND lease=$2 AND revoked=0 AND expires>$3',[...scopeKey(scope),now]).then(x=>x.rows[0]);
  }
  async grant(scope:TunnelScope,token:string,owner?:Principal){
    if(!secret(token))throw failure();
    return this.#tx(async(tx,now)=>{
      await this.#purge(tx,now);
      const live=(await tx.query<{node:string}>('SELECT node FROM tunnel_leases WHERE expires>$1 AND revoked=0 LIMIT 64',[now])).rows;
      if(live.length>=64||owner&&live.some(item=>item.node===scope.nodeId))throw failure();
      const expires=now+windowMs;
      await tx.query('INSERT INTO tunnel_leases(node,lease,token_hash,expires,tenant,actor) VALUES ($1,$2,$3,$4,$5,$6)',
        [...scopeKey(scope),digest(token),expires,owner?.tenant??null,owner?.actor??null]);
      return expires;
    });
  }
  ownerStatus(owner:Principal){
    return this.#tx(async(tx,now)=>{
      await this.#purge(tx,now);
      const rows=(await tx.query<LeaseRow&ReadinessRow>(`SELECT l.node,l.lease,l.expires,l.last_seen,r.observed_at,r.task_ids FROM tunnel_leases l
        LEFT JOIN tunnel_readiness r ON r.node=l.node AND r.lease=l.lease
        WHERE l.tenant=$1 AND l.actor=$2 AND l.revoked=0 AND l.expires>$3 ORDER BY l.node,l.lease LIMIT 64`,[owner.tenant,owner.actor,now])).rows;
      return rows.map(r=>{
        const lastSeen=r.last_seen===null?null:Number(r.last_seen);
        return {nodeId:r.node,leaseId:r.lease,expiresAt:Number(r.expires),lastSeen,observedAgeMs:lastSeen===null?null:now-lastSeen,...deviceReadiness(r,now)};
      });
    });
  }
  issueReadiness(scope:TunnelScope,challenge:string){
    if(!readinessTicket(challenge))throw failure();
    return this.#tx(async(tx,now)=>{
      const row=await this.#active(tx,scope,now);
      if(!row?.tenant||!row.actor)return false;
      await tx.query(`INSERT INTO tunnel_readiness(node,lease,ticket_hash,ticket_until) VALUES ($1,$2,$3,$4)
        ON CONFLICT(node,lease) DO UPDATE SET ticket_hash=excluded.ticket_hash,ticket_until=excluded.ticket_until`,
        [...scopeKey(scope),digest(challenge),now+readinessTicketMs]);
      return true;
    });
  }
  attestReadiness(scope:TunnelScope,challenge:string,taskIds:readonly string[]){
    if(!readinessTicket(challenge)||!readinessTasks(taskIds))throw failure();
    return this.#tx(async(tx,now)=>{
      if(!await this.#active(tx,scope,now))return false;
      const {rows}=await tx.query(`UPDATE tunnel_readiness SET ticket_hash=NULL,ticket_until=NULL,observed_at=$3,task_ids=$4
        WHERE node=$1 AND lease=$2 AND ticket_hash=$5 AND ticket_until>$3 RETURNING node`,
        [...scopeKey(scope),now,JSON.stringify(taskIds),digest(challenge)]);
      return rows.length===1;
    });
  }
  ownerReadiness(owner:Principal,scope:TunnelScope,taskId:string){
    return this.#tx(async(tx,now)=>{
      const row=await this.#active(tx,scope,now);
      if(!readinessTasks([taskId])||!row||!owned(row,owner))return;
      const ready=(await tx.query<ReadinessRow>('SELECT observed_at,task_ids FROM tunnel_readiness WHERE node=$1 AND lease=$2',scopeKey(scope))).rows[0];
      return taskReadiness(ready,now,taskId);
    });
  }
  ownerTaskStatus(owner:Principal,scope:TunnelScope,taskId:string):Promise<TunnelTaskMetadata|undefined>{
    return this.#tx(async(tx,now)=>{
      const lease=await this.#active(tx,scope,now);
      if(!slug(taskId)||!lease||!owned(lease,owner))return undefined;
      const key=[...scopeKey(scope),taskId];
      if(!(await tx.query('SELECT 1 FROM tunnel_commands WHERE node=$1 AND lease=$2 AND task=$3 LIMIT 1',key)).rows.length)return undefined;
      const events=(await tx.query<{kind:string}>('SELECT kind FROM tunnel_events WHERE node=$1 AND lease=$2 AND task=$3 ORDER BY seq',key)).rows;
      return {lastSeen:lease.last_seen===null?null:Number(lease.last_seen),...summarizeTunnelTask(events.map(e=>e.kind))};
    });
  }
  async authenticate(header:string){
    if(typeof header!=='string'||!/^Bearer [a-f0-9]{64}$/.test(header))return undefined;
    const row=await this.#tx(async(tx,now)=>(await tx.query<Pick<LeaseRow,'node'|'lease'>>(`
      UPDATE tunnel_leases SET last_seen=$2 WHERE token_hash=$1 AND revoked=0 AND expires>$2 RETURNING node,lease`,
      [digest(header.slice(7)),now])).rows[0]);
    if(!row)return undefined;
    const scope=Object.freeze({nodeId:row.node,leaseId:row.lease});
    return {...scope,valid:()=>this.#tx(async(tx,now)=>Boolean(await this.#active(tx,scope,now)))};
  }
  revoke(scope:TunnelScope,owner?:Principal){
    return this.#tx(async(tx,now)=>{
      const row=await this.#active(tx,scope,now);
      if(!row||!owned(row,owner))return false;
      return Boolean((await tx.query('UPDATE tunnel_leases SET revoked=1 WHERE node=$1 AND lease=$2 RETURNING node',scopeKey(scope))).rows[0]);
    });
  }
  append(scope:TunnelScope,kind:TunnelCommand['kind'],taskId:string,intent?:TunnelIntent){
    if(!commands.includes(kind)||!slug(taskId)||(intent&&!slug(intent.requestId)))throw failure();
    return this.#tx(async(tx,now)=>{
      const row=await this.#active(tx,scope,now);
      if(!row||!owned(row,intent?.owner))return undefined;
      const key=scopeKey(scope);
      if(intent){
        const receipt=(await tx.query<{seq:number;kind:string;task:string}>(
          'SELECT seq,kind,task FROM tunnel_commands WHERE node=$1 AND lease=$2 AND request_id=$3',[...key,intent.requestId])).rows[0];
        if(receipt)return receipt.kind===kind&&receipt.task===taskId?receipt.seq:undefined;
      }
      const seq=(await tx.query<{next:number}>('SELECT COALESCE(MAX(seq),0)+1 AS next FROM tunnel_commands WHERE node=$1 AND lease=$2',key)).rows[0]?.next;
      if(seq===undefined||!validSeq(seq)||seq>128)throw failure();
      await tx.query('INSERT INTO tunnel_commands(node,lease,seq,kind,task,request_id) VALUES($1,$2,$3,$4,$5,$6)',
        [...key,seq,kind,taskId,intent?.requestId??null]);
      return seq;
    });
  }
  after(scope:TunnelScope,after:number){
    if(!Number.isSafeInteger(after)||after<0)throw failure();
    return this.#tx(async(tx,now)=>{
      if(!await this.#active(tx,scope,now))return undefined;
      const key=scopeKey(scope);
      const last=(await tx.query<{last:number}>('SELECT COALESCE(MAX(seq),0) AS last FROM tunnel_commands WHERE node=$1 AND lease=$2',key)).rows[0]?.last;
      if(last===undefined||after>last)return undefined;
      return (await tx.query<TunnelCommand>('SELECT seq,kind,task AS "taskId" FROM tunnel_commands WHERE node=$1 AND lease=$2 AND seq>$3 ORDER BY seq LIMIT 32',[...key,after])).rows;
    });
  }
  accept(scope:TunnelScope,input:readonly TunnelEvent[]){
    const batch=input.map(e=>({seq:e.seq,kind:e.kind,taskId:e.taskId}));
    const start=batch[0],endOfBatch=batch.at(-1);
    if(!start||!endOfBatch||batch.length>16||
      batch.some((x,i)=>!validSeq(x.seq)||!events.includes(x.kind)||!slug(x.taskId)||x.seq!==start.seq+i))throw failure();
    const first=start.seq,last=endOfBatch.seq;
    return this.#tx(async(tx,now)=>{
      if(!await this.#active(tx,scope,now))return undefined;
      const key=scopeKey(scope);
      const end=(await tx.query<{last:number}>('SELECT COALESCE(MAX(seq),0) AS last FROM tunnel_events WHERE node=$1 AND lease=$2',key)).rows[0]?.last;
      if(end===undefined)return undefined;
      if(last<=end){
        const previous=(await tx.query<TunnelEvent>('SELECT seq,kind,task AS "taskId" FROM tunnel_events WHERE node=$1 AND lease=$2 AND seq BETWEEN $3 AND $4 ORDER BY seq',[...key,first,last])).rows;
        return previous.length===batch.length&&previous.every((value,i)=>{
          const requested=batch[i];
          return requested&&value.seq===requested.seq&&value.kind===requested.kind&&value.taskId===requested.taskId;
        })?last:undefined;
      }
      if(first!==end+1||last>256)return undefined;
      const tasks=(await tx.query<{task:string;kind:string}>('SELECT DISTINCT task,kind FROM tunnel_commands WHERE node=$1 AND lease=$2 AND task=ANY($3::text[])',[...key,batch.map(x=>x.taskId)])).rows;
      if(batch.some(value=>!tasks.some(row=>row.task===value.taskId&&(['accepted','refused','finished'].includes(value.kind)||row.kind==='TASK_DISPATCH'||row.kind==='TASK_OBSERVE'))))return undefined;
      for(const value of batch)
        await tx.query('INSERT INTO tunnel_events(node,lease,seq,kind,task) VALUES($1,$2,$3,$4,$5)',[...key,value.seq,value.kind,value.taskId]);
      return last;
    });
  }
}
