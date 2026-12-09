import {createHmac,randomInt,randomUUID,timingSafeEqual} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import type {MockPairRequest,Principal} from '../../protocol/preview.ts';
import {ensureMockDeviceTables} from './mock-device.ts';
import {MockDeviceGrants} from './mock-device-grants.ts';

const lifetime=120_000,attemptLimit=5,issueLimit=16;
type Outcome=
  | {kind:'issued';challengeId:string;code:string;expiresAt:number}
  | {kind:'status';paired:boolean}
  | {kind:'revoked';revoked:boolean}
  | {kind:'paired';nodeId:string}
  | {kind:'refused'}
  | {kind:'limit'};

export class MockPairing {
  private readonly db:DatabaseSync;
  private readonly key:Buffer;
  private readonly now:()=>number;
  private readonly grants:MockDeviceGrants;
  constructor(path:string,installationSecret:string,now=Date.now){
    if(installationSecret.length<32)throw new Error('模拟配对要求私有本地令牌');
    this.now=now;
    this.key=createHmac('sha256',installationSecret).update('rundo/mock-pair/key/v1').digest();
    this.db=new DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS mock_pair_challenges (
        tenant TEXT NOT NULL,actor TEXT NOT NULL,node_id TEXT NOT NULL,id TEXT NOT NULL,
        digest BLOB NOT NULL,expires_at INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(tenant,actor,node_id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS mock_pair_bindings (
        tenant TEXT NOT NULL,actor TEXT NOT NULL,node_id TEXT NOT NULL,paired_at INTEGER NOT NULL,
        PRIMARY KEY(tenant,actor,node_id)
      ) WITHOUT ROWID;
    `);
    ensureMockDeviceTables(this.db);
    this.grants=new MockDeviceGrants(this.db,this.key,this.now);
  }
  close(){this.grants.close();this.key.fill(0);this.db.close();}
  pairedNodes(who:Principal){
    return this.db.prepare(`SELECT b.node_id AS nodeId,
      CASE WHEN d.node_id IS NULL THEN 'offline' ELSE COALESCE(e.state,'connected') END AS state
      FROM mock_pair_bindings b LEFT JOIN mock_devices d
        ON d.tenant=b.tenant AND d.actor=b.actor AND d.node_id=b.node_id AND d.expires_at>?
      LEFT JOIN mock_device_events e ON e.lease_id=d.lease_id AND e.seq=d.last_seq
      WHERE b.tenant=? AND b.actor=? ORDER BY b.node_id LIMIT ${issueLimit}`)
      .all(this.now(),who.tenant,who.actor);
  }
  issueDeviceGrant(who:Principal,nodeId:string){return this.grants.issue(who,nodeId);}
  authorizeDeviceGrant(token:string){try{return this.grants.authorize(token);}catch{return undefined;}}
  private digest(who:Principal,nodeId:string,id:string,code:string){
    return createHmac('sha256',this.key).update(JSON.stringify([who.tenant,who.actor,nodeId,id,code])).digest();
  }
  request(who:Principal,input:MockPairRequest):Outcome{
    // Lock admission, decrement and consumption together; invalid guesses still commit their budget.
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const result=this.apply(who,input);
      this.db.exec('COMMIT');
      return result;
    }catch(err){this.db.exec('ROLLBACK');throw err;}
  }
  private apply(who:Principal,input:MockPairRequest):Outcome{
    const key=[who.tenant,who.actor,input.nodeId] as const,now=this.now();
    const binding=this.db.prepare('SELECT 1 FROM mock_pair_bindings WHERE tenant=? AND actor=? AND node_id=?').get(...key);
    if(input.op==='status')return {kind:'status',paired:Boolean(binding)};
    if(input.op==='revoke'){
      const dropped=this.db.prepare('DELETE FROM mock_pair_challenges WHERE tenant=? AND actor=? AND node_id=?').run(...key);
      if(binding){
        this.db.prepare('DELETE FROM mock_pair_bindings WHERE tenant=? AND actor=? AND node_id=?').run(...key);
        // Invalidate the old lease and cascade its events in this same writer transaction.
        // Keep offer IDs as dedupe receipts; a fresh lease cannot acknowledge an old one.
        this.db.prepare('DELETE FROM mock_devices WHERE tenant=? AND actor=? AND node_id=?').run(...key);
      }
      return {kind:'revoked',revoked:Boolean(binding)||Number(dropped.changes)>0};
    }
    if(binding)return {kind:'refused'};
    const row=this.db.prepare('SELECT id,digest,expires_at,attempts FROM mock_pair_challenges WHERE tenant=? AND actor=? AND node_id=?')
      .get(...key);
    if(input.op==='issue'){
      if(row&&Number(row.expires_at)>now)return {kind:'refused'};
      this.db.prepare('DELETE FROM mock_pair_challenges WHERE tenant=? AND actor=? AND expires_at<=?').run(who.tenant,who.actor,now);
      const active=this.db.prepare('SELECT count(*) AS count FROM mock_pair_challenges WHERE tenant=? AND actor=?').get(who.tenant,who.actor);
      const paired=this.db.prepare('SELECT count(*) AS count FROM mock_pair_bindings WHERE tenant=? AND actor=?').get(who.tenant,who.actor);
      if(Number(active?.count)+Number(paired?.count)>=issueLimit)return {kind:'limit'};
      const id=randomUUID(),code=String(randomInt(1_000_000)).padStart(6,'0'),expiresAt=now+lifetime;
      this.db.prepare('INSERT INTO mock_pair_challenges VALUES(?,?,?,?,?,?,0)')
        .run(...key,id,this.digest(who,input.nodeId,id,code),expiresAt);
      return {kind:'issued',challengeId:id,code,expiresAt};
    }
    if(!row||row.id!==input.challengeId||Number(row.expires_at)<=now||Number(row.attempts)>=attemptLimit)
      return {kind:'refused'};
    this.db.prepare('UPDATE mock_pair_challenges SET attempts=attempts+1 WHERE tenant=? AND actor=? AND node_id=?').run(...key);
    const hash=this.digest(who,input.nodeId,input.challengeId,input.code);
    if(!(row.digest instanceof Uint8Array)||!timingSafeEqual(hash,row.digest))return {kind:'refused'};
    this.db.prepare('INSERT INTO mock_pair_bindings VALUES(?,?,?,?)').run(...key,now);
    this.db.prepare('DELETE FROM mock_pair_challenges WHERE tenant=? AND actor=? AND node_id=?').run(...key);
    return {kind:'paired',nodeId:input.nodeId};
  }
}
