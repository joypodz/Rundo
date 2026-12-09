import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { MockDeviceOfferRequest, MockDeviceRequest, Principal } from '../../protocol/preview.ts';

const leaseMs=180_000,maxDevices=16,maxEvents=64;
type Row={leaseId:string;requestId:string;expiresAt:number;lastSeq:number};
type Entry={seq:number;state:'idle'|'busy'};
type ErrorCode='unpaired'|'task_unavailable'|'offer_unavailable'|'request_conflict'|'offline'|'leased'|'capacity'|'cursor_expired'|'sequence_conflict';
export class MockDeviceError extends Error {
  readonly code:ErrorCode;
  constructor(code:ErrorCode){super(code);this.code=code;}
}
/** Shared by the device and pairing writer connections. */
export function ensureMockDeviceTables(db:DatabaseSync){
  db.exec(`
      CREATE TABLE IF NOT EXISTS mock_devices(
        tenant TEXT NOT NULL,actor TEXT NOT NULL,node_id TEXT NOT NULL,
        lease_id TEXT NOT NULL UNIQUE,request_id TEXT NOT NULL,expires_at INTEGER NOT NULL,last_seq INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(tenant,actor,node_id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS mock_device_events(
        lease_id TEXT NOT NULL REFERENCES mock_devices(lease_id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN ('idle','busy')),PRIMARY KEY(lease_id,seq)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS mock_device_offers(
        id TEXT PRIMARY KEY,tenant TEXT NOT NULL,actor TEXT NOT NULL,node_id TEXT NOT NULL,lease_id TEXT NOT NULL,
        request_id TEXT NOT NULL,task_id TEXT NOT NULL,expires_at INTEGER NOT NULL,accepted INTEGER NOT NULL DEFAULT 0,
        UNIQUE(tenant,actor,request_id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS mock_device_offer_revocations(
        offer_id TEXT PRIMARY KEY REFERENCES mock_device_offers(id),revoked_at INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS mock_device_offer_events(
        offer_id TEXT NOT NULL REFERENCES mock_device_offers(id),
        seq INTEGER NOT NULL CHECK(seq BETWEEN 1 AND 16),
        checkpoint TEXT NOT NULL CHECK(checkpoint IN ('started','progress','finished','withdrawn')),
        PRIMARY KEY(offer_id,seq)
      ) WITHOUT ROWID;
  `);
}
export class MockDevices {
  private readonly db:DatabaseSync;
  private readonly now:()=>number;
  readonly pairingRequired:boolean;
  constructor(path:string,now=Date.now,pairingRequired=false){
    this.now=now;this.pairingRequired=pairingRequired;
    this.db=new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
    ensureMockDeviceTables(this.db);
  }
  close(){this.db.close();}

  pulse(who:Principal){
    const gate=this.pairingRequired?`AND EXISTS(SELECT 1 FROM mock_pair_bindings b
      WHERE b.tenant=d.tenant AND b.actor=d.actor AND b.node_id=d.node_id)`:'';
    const rows=this.db.prepare(`SELECT e.state FROM mock_devices d LEFT JOIN mock_device_events e
      ON e.lease_id=d.lease_id AND e.seq=d.last_seq
      WHERE d.tenant=? AND d.actor=? AND d.expires_at>? ${gate} LIMIT ${maxDevices}`)
      .all(who.tenant,who.actor,this.now());
    return {online:rows.length,idle:rows.filter(row=>row.state==='idle').length,busy:rows.filter(row=>row.state==='busy').length};
  }
  idleNodes(who:Principal){
    const gate=this.pairingRequired?`AND EXISTS(SELECT 1 FROM mock_pair_bindings b
      WHERE b.tenant=d.tenant AND b.actor=d.actor AND b.node_id=d.node_id)`:'';
    // Discovery projects only ready node IDs, never a lease credential or stale state.
    return this.db.prepare(`SELECT d.node_id AS nodeId FROM mock_devices d
      JOIN mock_device_events e ON e.lease_id=d.lease_id AND e.seq=d.last_seq
      WHERE d.tenant=? AND d.actor=? AND d.expires_at>? AND e.state='idle' ${gate}
      ORDER BY d.node_id LIMIT ${maxDevices}`).all(who.tenant,who.actor,this.now()).map(row=>String(row.nodeId));
  }

  private canOffer(who:Principal,taskId:string){
    return Boolean(this.db.prepare(`SELECT 1 FROM tasks t WHERE t.tenant=? AND t.actor=? AND t.id=?
      AND t.driver_id='preview-mock' AND NOT t.cancel_pending AND t.state IN ('queued','submitting','running')
      AND NOT EXISTS(SELECT 1 FROM external_sources e WHERE e.task_id=t.id)
      AND NOT EXISTS(SELECT 1 FROM approvals a WHERE a.task_id=t.id AND a.state<>'approved')`)
      .get(who.tenant,who.actor,taskId));
  }
  offer(who:Principal,input:MockDeviceOfferRequest){
    return this.transaction(()=>{
      const now=this.now(),bind=[who.tenant,who.actor] as const;
      const prior=this.db.prepare(`SELECT id,node_id,task_id,expires_at FROM mock_device_offers
        WHERE tenant=? AND actor=? AND request_id=?`).get(...bind,input.requestId);
      if(prior){
        if(prior.node_id!==input.nodeId||prior.task_id!==input.taskId)throw new MockDeviceError('request_conflict');
        return {id:String(prior.id),expiresAt:Number(prior.expires_at),duplicate:true};
      }
      if(!this.canOffer(who,input.taskId))throw new MockDeviceError('task_unavailable');
      if(!this.idleNodes(who).includes(input.nodeId))throw new MockDeviceError('offline');
      const node=this.db.prepare(`SELECT lease_id,expires_at FROM mock_devices
        WHERE tenant=? AND actor=? AND node_id=?`).get(...bind,input.nodeId)!;
      if(this.db.prepare(`SELECT 1 FROM mock_device_offers WHERE lease_id=? AND accepted=0 AND expires_at>?
        AND NOT EXISTS(SELECT 1 FROM mock_device_offer_revocations r WHERE r.offer_id=mock_device_offers.id)`)
        .get(node.lease_id!,now))throw new MockDeviceError('leased');
      const count=this.db.prepare('SELECT count(*) AS n FROM mock_device_offers WHERE tenant=? AND actor=?').get(...bind);
      if(Number(count?.n)>=64)throw new MockDeviceError('capacity');
      const id=randomUUID(),expiresAt=Math.min(now+60_000,Number(node.expires_at));
      this.db.prepare('INSERT INTO mock_device_offers VALUES(?,?,?,?,?,?,?,?,0)')
        .run(id,...bind,input.nodeId,node.lease_id!,input.requestId,input.taskId,expiresAt);
      return {id,expiresAt,duplicate:false};
    });
  }

  offerEvents(who:Principal,id:string){
    const offer=this.db.prepare('SELECT id FROM mock_device_offers WHERE id=? AND tenant=? AND actor=?')
      .get(id,who.tenant,who.actor);
    if(!offer)return undefined;
    return this.db.prepare('SELECT seq,checkpoint FROM mock_device_offer_events WHERE offer_id=? ORDER BY seq LIMIT 16')
      .all(id).map(row=>({seq:Number(row.seq),checkpoint:String(row.checkpoint)}));
  }
  offerOverview(who:Principal,id:string){
    const offer=this.db.prepare(`SELECT o.task_id AS taskId,o.accepted,o.expires_at AS expiresAt,
      d.expires_at AS leaseExpiresAt,r.revoked_at AS revokedAt FROM mock_device_offers o
      LEFT JOIN mock_device_offer_revocations r ON r.offer_id=o.id LEFT JOIN mock_devices d
      ON d.tenant=o.tenant AND d.actor=o.actor AND d.node_id=o.node_id AND d.lease_id=o.lease_id
      WHERE o.id=? AND o.tenant=? AND o.actor=?`).get(id,who.tenant,who.actor);
    if(!offer)return undefined;
    const events=this.offerEvents(who,id)!;
    const now=this.now(),last=events.at(-1)?.checkpoint;
    const state=last==='finished'?'finished':last==='withdrawn'||offer.revokedAt!==null||!this.canOffer(who,String(offer.taskId))?'withdrawn':
      Number(offer.leaseExpiresAt??0)<=now?'lease-ended':Number(offer.expiresAt)<=now?'expired':
      offer.accepted?'accepted':'offered';
    // This projection never advances the task or renews the device lease.
    return {events,state,expiresAt:Number(offer.expiresAt)};
  }

  offerHistoryForTask(who:Principal,taskId:string){
    // One consistent read; no lease extension, new offer, or task state transition.
    this.db.exec('BEGIN');
    try{
      const task=this.db.prepare(`SELECT 1 FROM tasks t WHERE t.id=? AND t.tenant=? AND t.actor=?
        AND t.driver_id='preview-mock' AND NOT EXISTS(SELECT 1 FROM external_sources e WHERE e.task_id=t.id)`)
        .get(taskId,who.tenant,who.actor);
      if(!task)return undefined;
      const offers=this.db.prepare(`SELECT id FROM mock_device_offers WHERE tenant=? AND actor=? AND task_id=?
        ORDER BY expires_at DESC,id LIMIT 9`).all(who.tenant,who.actor,taskId);
      // Legacy rows have no issue timestamp; do not claim that deadline order is issue order.
      return {offers:offers.slice(0,8).map(row=>this.offerOverview(who,String(row.id))!),hasMore:offers.length>8};
    }finally{this.db.exec('ROLLBACK');}
  }

  revokeOffer(who:Principal,id:string){
    return this.transaction(()=>{
      const offer=this.offerOverview(who,id);
      if(!offer)return undefined;
      if(this.db.prepare('SELECT 1 FROM mock_device_offer_revocations WHERE offer_id=?').get(id))
        return {offerId:id,duplicate:true,mockOnly:true as const};
      if(offer.state!=='offered'&&offer.state!=='accepted')throw new MockDeviceError('offer_unavailable');
      this.db.prepare('INSERT INTO mock_device_offer_revocations VALUES(?,?)').run(id,this.now());
      return {offerId:id,duplicate:false,mockOnly:true as const};
    });
  }

  request(who:Principal,input:MockDeviceRequest){
    // Serialize lease ownership, offers and stream writes in the same ledger.
    return this.transaction(()=>({v:1 as const,...this.apply(who,input)}));
  }
  private transaction<T>(fn:()=>T){
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const result=fn();
      this.db.exec('COMMIT');
      return result;
    }catch(error){
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  private apply(who:Principal,input:MockDeviceRequest){
    const key=[who.tenant,who.actor,input.nodeId] as const,now=this.now();
    // A synthetic binding is an extra local gate, never a bearer credential.
    // Check it in the writer transaction for both HTTP and WebSocket ingress.
    if(this.pairingRequired&&!this.db.prepare(
      'SELECT 1 FROM mock_pair_bindings WHERE tenant=? AND actor=? AND node_id=?').get(...key))
      throw new MockDeviceError('unpaired');
    const row=this.db.prepare(`SELECT lease_id AS leaseId,request_id AS requestId,expires_at AS expiresAt,last_seq AS lastSeq
      FROM mock_devices WHERE tenant=? AND actor=? AND node_id=?`).get(...key) as Row|undefined;
    if(input.op==='register'){
      if(row&&row.expiresAt>now){
        if(row.requestId!==input.requestId)throw new MockDeviceError('leased');
        return {leaseId:row.leaseId,expiresAt:row.expiresAt};
      }
      this.db.prepare('DELETE FROM mock_devices WHERE tenant=? AND actor=? AND expires_at<=?').run(who.tenant,who.actor,now);
      const count=this.db.prepare('SELECT count(*) AS count FROM mock_devices WHERE tenant=? AND actor=?')
        .get(who.tenant,who.actor);
      if(Number(count?.count)>=maxDevices)throw new MockDeviceError('capacity');
      const leaseId=randomUUID(),expiresAt=now+leaseMs;
      this.db.prepare(`INSERT INTO mock_devices(tenant,actor,node_id,lease_id,request_id,expires_at)
        VALUES(?,?,?,?,?,?)`).run(...key,leaseId,input.requestId,expiresAt);
      return {leaseId,expiresAt};
    }
    if(!row||row.expiresAt<=now||row.leaseId!==input.leaseId)throw new MockDeviceError('offline');
    if(input.op==='heartbeat'){
      const expiresAt=now+leaseMs;
      this.db.prepare('UPDATE mock_devices SET expires_at=? WHERE lease_id=?').run(expiresAt,row.leaseId);
      return {expiresAt};
    }
    if(input.op==='offers'){
      const items=this.db.prepare(`SELECT id,task_id AS taskId,expires_at AS expiresAt FROM mock_device_offers
        WHERE lease_id=? AND expires_at>? AND accepted=0
        AND NOT EXISTS(SELECT 1 FROM mock_device_offer_revocations r WHERE r.offer_id=mock_device_offers.id)
        ORDER BY id LIMIT 4`).all(row.leaseId,now);
      return {offers:items.filter(item=>this.canOffer(who,String(item.taskId))).map(item=>({
        id:String(item.id),taskId:String(item.taskId),expiresAt:Number(item.expiresAt),
      }))};
    }
    if(input.op==='offer_ack'||input.op==='offer_state'||input.op==='offer_report'){
      const offer=this.db.prepare(`SELECT id,task_id,accepted FROM mock_device_offers
        WHERE id=? AND lease_id=? AND expires_at>?`).get(input.offerId,row.leaseId,now);
      if(!offer)throw new MockDeviceError('offer_unavailable');
      const revoked=Boolean(this.db.prepare('SELECT 1 FROM mock_device_offer_revocations WHERE offer_id=?').get(input.offerId));
      const available=!revoked&&this.canOffer(who,String(offer.task_id));
      if(input.op==='offer_state')return {offerId:input.offerId,state:available?(offer.accepted?'accepted':'offered'):'withdrawn',mockOnly:true};
      if(input.op==='offer_report'){
        if(!offer.accepted)throw new MockDeviceError('offer_unavailable');
        const saved=this.db.prepare('SELECT checkpoint FROM mock_device_offer_events WHERE offer_id=? AND seq=?').get(input.offerId,input.seq);
        if(saved){
          if(saved.checkpoint!==input.checkpoint)throw new MockDeviceError('sequence_conflict');
          return {offerId:input.offerId,ack:input.seq,duplicate:true,mockOnly:true};
        }
        const latest=this.db.prepare('SELECT seq,checkpoint FROM mock_device_offer_events WHERE offer_id=? ORDER BY seq DESC LIMIT 1').get(input.offerId);
        if(input.seq!==Number(latest?.seq??0)+1||
          (latest?input.checkpoint==='started':!['started','withdrawn'].includes(input.checkpoint)))
          throw new MockDeviceError('sequence_conflict');
        // Reports are telemetry, not permission to do work or set the task's real state.
        if(available===(input.checkpoint==='withdrawn')||latest?.checkpoint==='finished'||latest?.checkpoint==='withdrawn')
          throw new MockDeviceError('offer_unavailable');
        this.db.prepare('INSERT INTO mock_device_offer_events VALUES(?,?,?)').run(input.offerId,input.seq,input.checkpoint);
        return {offerId:input.offerId,ack:input.seq,duplicate:false,mockOnly:true};
      }
      if(revoked||(!offer.accepted&&!available))throw new MockDeviceError('offer_unavailable');
      this.db.prepare('UPDATE mock_device_offers SET accepted=1 WHERE id=?').run(input.offerId);
      return {offerId:input.offerId,duplicate:Boolean(offer.accepted)};
    }
    if(input.op==='snapshot'){
      const latest=this.db.prepare('SELECT state FROM mock_device_events WHERE lease_id=? AND seq=?').get(row.leaseId,row.lastSeq);
      return {nextAfter:row.lastSeq,state:latest?.state??null};
    }
    if(input.op==='resume'){
      // An expired cursor requires explicit resync; never skip dropped events silently.
      if(input.after<row.lastSeq-maxEvents)throw new MockDeviceError('cursor_expired');
      if(input.after>row.lastSeq)throw new MockDeviceError('sequence_conflict');
      const events=this.db.prepare('SELECT seq,state FROM mock_device_events WHERE lease_id=? AND seq>? ORDER BY seq')
        .all(row.leaseId,input.after) as Entry[];
      return {nextAfter:row.lastSeq,events};
    }
    const updates=input.op==='status_batch'?input.entries:[{seq:input.seq,state:input.state}];
    let seen=row.lastSeq;
    const readEvent=this.db.prepare('SELECT state FROM mock_device_events WHERE lease_id=? AND seq=?'),
      append=this.db.prepare('INSERT INTO mock_device_events VALUES(?,?,?)');
    for(const item of updates){
      if(item.seq<=row.lastSeq){
        const saved=readEvent.get(row.leaseId,item.seq);
        if(!saved)throw new MockDeviceError('cursor_expired');
        if(saved.state!==item.state)throw new MockDeviceError('sequence_conflict');
      }else{
        if(item.seq!==seen+1)throw new MockDeviceError('sequence_conflict');
        append.run(row.leaseId,item.seq,item.state);seen=item.seq;
      }
    }
    // A conflicting batch rolls back as one transaction; only then do we advance the exact lease cursor.
    if(seen>row.lastSeq){
      this.db.prepare('UPDATE mock_devices SET last_seq=? WHERE lease_id=?').run(seen,row.leaseId);
      this.db.prepare('DELETE FROM mock_device_events WHERE lease_id=? AND seq<=?').run(row.leaseId,seen-maxEvents);
    }
    return {ack:updates.at(-1)!.seq,duplicate:seen===row.lastSeq};
  }
}
