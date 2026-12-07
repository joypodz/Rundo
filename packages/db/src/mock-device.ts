import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { MockDeviceRequest, Principal } from '@rundo/protocol';

const leaseMs=180_000,maxDevices=16,maxEvents=64;
type Row={leaseId:string;requestId:string;expiresAt:number;lastSeq:number};
type Entry={seq:number;state:'idle'|'busy'};
type ErrorCode='unpaired'|'offline'|'leased'|'capacity'|'cursor_expired'|'sequence_conflict';
export class MockDeviceError extends Error {
  readonly code:ErrorCode;
  constructor(code:ErrorCode){super(code);this.code=code;}
}
export class MockDevices {
  private readonly db:DatabaseSync;
  private readonly now:()=>number;
  readonly pairingRequired:boolean;
  constructor(path:string,now=Date.now,pairingRequired=false){
    this.now=now;this.pairingRequired=pairingRequired;
    this.db=new DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS mock_devices(
        tenant TEXT NOT NULL,actor TEXT NOT NULL,node_id TEXT NOT NULL,
        lease_id TEXT NOT NULL UNIQUE,request_id TEXT NOT NULL,expires_at INTEGER NOT NULL,last_seq INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(tenant,actor,node_id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS mock_device_events(
        lease_id TEXT NOT NULL REFERENCES mock_devices(lease_id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN ('idle','busy')),PRIMARY KEY(lease_id,seq)
      ) WITHOUT ROWID;
    `);
  }
  close(){this.db.close();}

  idleNodes(who:Principal){
    const gate=this.pairingRequired?`AND EXISTS(SELECT 1 FROM mock_pair_bindings b
      WHERE b.tenant=d.tenant AND b.actor=d.actor AND b.node_id=d.node_id)`:'';
    // Discovery projects only ready node IDs, never a lease credential or stale state.
    return this.db.prepare(`SELECT d.node_id AS nodeId FROM mock_devices d
      JOIN mock_device_events e ON e.lease_id=d.lease_id AND e.seq=d.last_seq
      WHERE d.tenant=? AND d.actor=? AND d.expires_at>? AND e.state='idle' ${gate}
      ORDER BY d.node_id LIMIT ${maxDevices}`).all(who.tenant,who.actor,this.now()).map(row=>String(row.nodeId));
  }

  request(who:Principal,input:MockDeviceRequest){
    // Serialize lease ownership and stream writes; a stale lease cannot append after replacement.
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const result=this.apply(who,input);
      this.db.exec('COMMIT');
      return {v:1 as const,...result};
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
    if(input.seq<=row.lastSeq){
      const saved=this.db.prepare('SELECT state FROM mock_device_events WHERE lease_id=? AND seq=?').get(row.leaseId,input.seq);
      if(!saved)throw new MockDeviceError('cursor_expired');
      if(saved.state!==input.state)throw new MockDeviceError('sequence_conflict');
      return {ack:input.seq,duplicate:true};
    }
    if(input.seq!==row.lastSeq+1)throw new MockDeviceError('sequence_conflict');
    this.db.prepare('INSERT INTO mock_device_events VALUES(?,?,?)').run(row.leaseId,input.seq,input.state);
    this.db.prepare('UPDATE mock_devices SET last_seq=? WHERE lease_id=?').run(input.seq,row.leaseId);
    this.db.prepare('DELETE FROM mock_device_events WHERE lease_id=? AND seq<=?').run(row.leaseId,input.seq-maxEvents);
    return {ack:input.seq,duplicate:false};
  }
}
