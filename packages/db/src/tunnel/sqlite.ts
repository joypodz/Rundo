import type {DatabaseSync} from 'node:sqlite';
import type {Principal} from '@rundo/protocol';
import {deviceReadiness,taskReadiness,readinessMigration,readinessTasks,readinessTicket,readinessTicketMs,type ReadinessRow,summarizeTunnelTask,tunnelCommands as commands,tunnelDigest as digest,tunnelEvents as events,tunnelFailure as failure,tunnelLeaseWindowMs as windowMs,
  tunnelSecret as secret,tunnelSlug as slug,tunnelValidSequence as validSeq,type TunnelScope,type TunnelCommand,type TunnelEvent,type TunnelStore,type TunnelTaskMetadata} from './contract.ts';
export type {TunnelScope,TunnelCommand,TunnelEvent,TunnelLease,TunnelStore} from './contract.ts';

export class SqliteTunnelStore implements TunnelStore{
  readonly #db:DatabaseSync;
  readonly #now:()=>number;
  constructor(db:DatabaseSync,clock=Date.now){
    this.#db=db;this.#now=clock;
    db.exec(`CREATE TABLE IF NOT EXISTS tunnel_clock(key INTEGER PRIMARY KEY CHECK(key=1), watermark INTEGER NOT NULL);
      INSERT OR IGNORE INTO tunnel_clock VALUES(1,0);
      CREATE TABLE IF NOT EXISTS tunnel_leases(
        node TEXT NOT NULL,lease TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL,
        expires INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(node,lease)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS tunnel_observations(
        node TEXT NOT NULL,lease TEXT NOT NULL,last_seen INTEGER NOT NULL,
        PRIMARY KEY(node,lease)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS tunnel_owner_bindings(
        node TEXT NOT NULL,lease TEXT NOT NULL,tenant TEXT NOT NULL,actor TEXT NOT NULL,
        PRIMARY KEY(node,lease)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS tunnel_command_receipts(
        node TEXT NOT NULL,lease TEXT NOT NULL,request_id TEXT NOT NULL,kind TEXT NOT NULL,task TEXT NOT NULL,seq INTEGER NOT NULL,
        PRIMARY KEY(node,lease,request_id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS tunnel_commands(
        node TEXT NOT NULL,lease TEXT NOT NULL,seq INTEGER NOT NULL,kind TEXT NOT NULL,task TEXT NOT NULL,
        PRIMARY KEY(node,lease,seq)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS tunnel_tasks_by_lease ON tunnel_commands(node,lease,task);
      CREATE TABLE IF NOT EXISTS tunnel_events(
        node TEXT NOT NULL,lease TEXT NOT NULL,seq INTEGER NOT NULL,kind TEXT NOT NULL,task TEXT NOT NULL,
        PRIMARY KEY(node,lease,seq)
      ) WITHOUT ROWID;
      ${readinessMigration}`);
  }
  #tx<T>(operation:()=>T){
    this.#db.exec('BEGIN IMMEDIATE');
    try{
      const result=operation();
      this.#db.exec('COMMIT');return result;
    }catch(error){this.#db.exec('ROLLBACK');throw error;}
  }
  #clock(){
    const now=this.#now();
    if(!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(now+windowMs))throw failure();
    // Persist the high-water mark so a clock rollback cannot revive an expired lease after restart.
    this.#db.prepare('UPDATE tunnel_clock SET watermark=MAX(watermark,?) WHERE key=1').run(now);
    return Number(this.#db.prepare('SELECT watermark FROM tunnel_clock WHERE key=1').get()?.watermark);
  }
  #purgeExpired(now:number){
    const leases=this.#db.prepare(`SELECT node,lease FROM tunnel_leases
      WHERE expires<=? AND revoked<>2 ORDER BY expires,node,lease LIMIT 16`).all(now);
    for(const row of leases){
      const args=[String(row.node),String(row.lease)] as const;
      this.#db.prepare('DELETE FROM tunnel_events WHERE node=? AND lease=?').run(...args);
      this.#db.prepare('DELETE FROM tunnel_observations WHERE node=? AND lease=?').run(...args);
      this.#db.prepare('DELETE FROM tunnel_readiness WHERE node=? AND lease=?').run(...args);
      this.#db.prepare('DELETE FROM tunnel_commands WHERE node=? AND lease=?').run(...args);
      this.#db.prepare('DELETE FROM tunnel_command_receipts WHERE node=? AND lease=?').run(...args);
      // Keep token hashes as tombstones so a stale token or lease cannot be reissued.
      this.#db.prepare('UPDATE tunnel_leases SET revoked=2 WHERE node=? AND lease=?').run(...args);
    }
  }
  purgeExpired(){
    this.#tx(()=>this.#purgeExpired(this.#clock()));
  }
  #scope(scope:TunnelScope):[string,string]{
    if(!slug(scope.nodeId)||!slug(scope.leaseId))throw failure();
    return [scope.nodeId,scope.leaseId];
  }
  #valid(scope:TunnelScope,now:number){
    return this.#db.prepare('SELECT 1 FROM tunnel_leases WHERE node=? AND lease=? AND revoked=0 AND expires>?')
      .get(...this.#scope(scope),now)!==undefined;
  }
  #owned(who:Principal,scope:TunnelScope){
    return this.#db.prepare('SELECT 1 FROM tunnel_owner_bindings WHERE node=? AND lease=? AND tenant=? AND actor=?')
      .get(...this.#scope(scope),who.tenant,who.actor)!==undefined;
  }
  // Called only from the trusted pairing service with a freshly generated per-lease token.
  grant(scope:TunnelScope,token:string,owner?:Principal){
    if(!secret(token))throw failure();
    return this.#tx(()=>{
      const now=this.#clock();
      this.#purgeExpired(now);
      const count=Number(this.#db.prepare('SELECT COUNT(*) AS total FROM tunnel_leases WHERE expires>? AND revoked=0').get(now)?.total);
      if(!Number.isSafeInteger(count)||count>=64)throw failure();
      if(owner&&this.#db.prepare('SELECT 1 FROM tunnel_leases WHERE node=? AND expires>? AND revoked=0').get(scope.nodeId,now))
        throw failure();
      this.#db.prepare('INSERT INTO tunnel_leases(node,lease,token_hash,expires) VALUES(?,?,?,?)')
        .run(...this.#scope(scope),digest(token),now+windowMs);
      if(owner)this.#db.prepare('INSERT INTO tunnel_owner_bindings VALUES(?,?,?,?)')
        .run(...this.#scope(scope),owner.tenant,owner.actor);
      return now+windowMs;
    });
  }
  ownerStatus(owner:Principal){
    return this.#tx(()=>{
      const now=this.#clock();
      this.#purgeExpired(now);
      const rows=this.#db.prepare(`SELECT l.node AS nodeId,l.lease AS leaseId,l.expires AS expiresAt,o.last_seen AS lastSeen,r.observed_at,r.task_ids
        FROM tunnel_leases l JOIN tunnel_owner_bindings a ON a.node=l.node AND a.lease=l.lease
        LEFT JOIN tunnel_observations o ON o.node=l.node AND o.lease=l.lease
        LEFT JOIN tunnel_readiness r ON r.node=l.node AND r.lease=l.lease
        WHERE a.tenant=? AND a.actor=? AND l.revoked=0 AND l.expires>? ORDER BY l.node,l.lease LIMIT 64`)
        .all(owner.tenant,owner.actor,now) as unknown as Array<{nodeId:string;leaseId:string;expiresAt:number;lastSeen:number|null}&ReadinessRow>;
      return rows.map(row=>({nodeId:row.nodeId,leaseId:row.leaseId,expiresAt:row.expiresAt,lastSeen:row.lastSeen,
        observedAgeMs:row.lastSeen===null?null:now-row.lastSeen,...deviceReadiness(row,now)}));
    });
  }
  issueReadiness(scope:TunnelScope,challenge:string){
    if(!readinessTicket(challenge))throw failure();
    return this.#tx(()=>{
      const now=this.#clock(),key=this.#scope(scope);
      if(!this.#valid(scope,now)||!this.#db.prepare('SELECT 1 FROM tunnel_owner_bindings WHERE node=? AND lease=?').get(...key))return false;
      this.#db.prepare(`INSERT INTO tunnel_readiness(node,lease,ticket_hash,ticket_until) VALUES (?,?,?,?)
        ON CONFLICT(node,lease) DO UPDATE SET ticket_hash=excluded.ticket_hash,ticket_until=excluded.ticket_until`)
        .run(...key,digest(challenge),now+readinessTicketMs);
      return true;
    });
  }
  attestReadiness(scope:TunnelScope,challenge:string,taskIds:readonly string[]){
    if(!readinessTicket(challenge)||!readinessTasks(taskIds))throw failure();
    return this.#tx(()=>{
      const now=this.#clock();
      if(!this.#valid(scope,now))return false;
      return this.#db.prepare(`UPDATE tunnel_readiness SET ticket_hash=NULL,ticket_until=NULL,observed_at=?,task_ids=?
        WHERE node=? AND lease=? AND ticket_hash=? AND ticket_until>?`)
        .run(now,JSON.stringify(taskIds),...this.#scope(scope),digest(challenge),now).changes===1;
    });
  }
  ownerReadiness(owner:Principal,scope:TunnelScope,taskId:string){
    return this.#tx(()=>{
      const now=this.#clock();
      if(!readinessTasks([taskId])||!this.#valid(scope,now)||!this.#owned(owner,scope))return;
      const row=this.#db.prepare('SELECT observed_at,task_ids FROM tunnel_readiness WHERE node=? AND lease=?').get(...this.#scope(scope)) as ReadinessRow|undefined;
      return taskReadiness(row,now,taskId);
    });
  }
  ownerTaskStatus(owner:Principal,scope:TunnelScope,taskId:string):TunnelTaskMetadata|undefined{
    return this.#tx(()=>{
      if(!slug(taskId)||!this.#valid(scope,this.#clock())||!this.#owned(owner,scope))return undefined;
      const key=this.#scope(scope);
      if(!this.#db.prepare('SELECT 1 FROM tunnel_commands WHERE node=? AND lease=? AND task=? LIMIT 1').get(...key,taskId))return undefined;
      const seen=this.#db.prepare('SELECT last_seen FROM tunnel_observations WHERE node=? AND lease=?').get(...key);
      const events=this.#db.prepare('SELECT kind FROM tunnel_events WHERE node=? AND lease=? AND task=? ORDER BY seq').all(...key,taskId);
      return {lastSeen:typeof seen?.last_seen==='number'?seen.last_seen:null,...summarizeTunnelTask(events.map(e=>String(e.kind)))};
    });
  }
  authenticate(header:string){
    if(typeof header!=='string'||!/^Bearer [a-f0-9]{64}$/.test(header))return undefined;
    const scope=this.#tx(()=>{
      const now=this.#clock();
      const found=this.#db.prepare('SELECT node AS nodeId,lease AS leaseId FROM tunnel_leases WHERE token_hash=? AND revoked=0 AND expires>?')
        .get(digest(header.slice(7)),now) as TunnelScope|undefined;
      if(found)this.#db.prepare(`INSERT INTO tunnel_observations VALUES(?,?,?)
        ON CONFLICT(node,lease) DO UPDATE SET last_seen=excluded.last_seen`).run(...this.#scope(found),now);
      return found;
    });
    if(!scope)return undefined;
    return Object.freeze({...scope,valid:()=>this.#tx(()=>this.#valid(scope,this.#clock()))});
  }
  revoke(scope:TunnelScope,owner?:Principal){
    return this.#tx(()=>(!owner||this.#owned(owner,scope))&&
      this.#db.prepare('UPDATE tunnel_leases SET revoked=1 WHERE node=? AND lease=? AND revoked=0')
        .run(...this.#scope(scope)).changes===1);
  }
  append(scope:TunnelScope,kind:TunnelCommand['kind'],taskId:string,intent?:Readonly<{owner:Principal;requestId:string}>){
    if(!commands.includes(kind)||!slug(taskId)||(intent&&!slug(intent.requestId)))throw failure();
    return this.#tx(()=>{
      if(!this.#valid(scope,this.#clock())||(intent&&!this.#owned(intent.owner,scope)))return undefined;
      const key=this.#scope(scope);
      if(intent){
        const receipt=this.#db.prepare('SELECT kind,task,seq FROM tunnel_command_receipts WHERE node=? AND lease=? AND request_id=?')
          .get(...key,intent.requestId);
        if(receipt)return receipt.kind===kind&&receipt.task===taskId?Number(receipt.seq):undefined;
      }
      const seq=Number(this.#db.prepare('SELECT COALESCE(MAX(seq),0)+1 AS next FROM tunnel_commands WHERE node=? AND lease=?').get(...key)?.next);
      if(!validSeq(seq)||seq>128)throw failure();
      this.#db.prepare('INSERT INTO tunnel_commands VALUES(?,?,?,?,?)').run(...key,seq,kind,taskId);
      // Publish a command and its replay key together; an HTTP retry cannot enqueue another one.
      if(intent)this.#db.prepare('INSERT INTO tunnel_command_receipts VALUES(?,?,?,?,?,?)')
        .run(...key,intent.requestId,kind,taskId,seq);
      return seq;
    });
  }
  after(scope:TunnelScope,after:number){
    if(!Number.isSafeInteger(after)||after<0)throw failure();
    return this.#tx(()=>{
      if(!this.#valid(scope,this.#clock()))return undefined;
      const key=this.#scope(scope);
      const end=Number(this.#db.prepare('SELECT COALESCE(MAX(seq),0) AS last FROM tunnel_commands WHERE node=? AND lease=?').get(...key)?.last);
      if(after>end)return undefined;
      return this.#db.prepare('SELECT seq,kind,task AS taskId FROM tunnel_commands WHERE node=? AND lease=? AND seq>? ORDER BY seq LIMIT 32')
        .all(...key,after) as unknown as TunnelCommand[];
    });
  }
  accept(scope:TunnelScope,input:readonly TunnelEvent[]){
    const batch=input.map(x=>({seq:x.seq,kind:x.kind,taskId:x.taskId}));
    const start=batch[0],endOfBatch=batch.at(-1);
    if(!start||!endOfBatch||batch.length>16||
      batch.some((x,i)=>!validSeq(x.seq)||!events.includes(x.kind)||!slug(x.taskId)||x.seq!==start.seq+i))throw failure();
    const first=start.seq,last=endOfBatch.seq;
    return this.#tx(()=>{
      if(!this.#valid(scope,this.#clock()))return undefined;
      const key=this.#scope(scope);
      const end=Number(this.#db.prepare('SELECT COALESCE(MAX(seq),0) AS last FROM tunnel_events WHERE node=? AND lease=?').get(...key)?.last);
      // A lost ACK can be retried, but only for a batch identical to the committed events.
      if(last<=end){
        const found=this.#db.prepare('SELECT seq,kind,task AS taskId FROM tunnel_events WHERE node=? AND lease=? AND seq BETWEEN ? AND ? ORDER BY seq').all(...key,first,last);
        return JSON.stringify(found)===JSON.stringify(batch)?last:undefined;
      }
      // Reject a partial replay or gap instead of acknowledging a batch we never committed as a unit.
      if(first!==end+1||last>256)return undefined;
      const dispatched=this.#db.prepare('SELECT 1 FROM tunnel_commands WHERE node=? AND lease=? AND task=? LIMIT 1');
      if(!batch.every(item=>Boolean(dispatched.get(...key,item.taskId))))return undefined;
      const canObserve=this.#db.prepare("SELECT 1 FROM tunnel_commands WHERE node=? AND lease=? AND task=? AND kind IN ('TASK_DISPATCH','TASK_OBSERVE') LIMIT 1");
      if(batch.some(item=>!['accepted','refused','finished'].includes(item.kind)&&!canObserve.get(...key,item.taskId)))return undefined;
      const insert=this.#db.prepare('INSERT INTO tunnel_events VALUES(?,?,?,?,?)');
      for(const item of batch)insert.run(...key,item.seq,item.kind,item.taskId);
      return last;
    });
  }
}
