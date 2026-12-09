import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {Principal} from '../../../../packages/protocol/src/index.ts';

const eligible=/^[a-z0-9][a-z0-9-]{0,62}$/;
const tokenPattern=/^rdm1\.([a-f0-9]{32})\.([a-f0-9]{64})$/;
const duration=120_000;
type Grant=Principal&{nodeId:string;issuedAt:number;expiresAt:number;hash:Uint8Array};

/** Dedicated, short-lived synthetic credentials; not a general preview bearer or OS credential. */
export class MockDeviceGrants {
  private readonly db:DatabaseSync;
  private readonly key:Buffer;
  private readonly now:()=>number;
  constructor(db:DatabaseSync,root:Buffer,now:()=>number){
    this.db=db;this.now=now;
    this.key=createHmac('sha256',root).update('rundo/mock-device-access/v1').digest();
    db.exec(`CREATE TABLE IF NOT EXISTS mock_device_grants(
      tenant TEXT NOT NULL, actor TEXT NOT NULL, node_id TEXT NOT NULL,
      id TEXT NOT NULL UNIQUE,hash BLOB NOT NULL,issued_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,
      PRIMARY KEY(tenant,actor,node_id),
      FOREIGN KEY(tenant,actor,node_id) REFERENCES mock_pair_bindings(tenant,actor,node_id) ON DELETE CASCADE
    ) WITHOUT ROWID;`);
  }
  private digest(id:string,secret:string,who:Principal,nodeId:string){
    return createHmac('sha256',this.key).update(JSON.stringify([id,secret,who.tenant,who.actor,nodeId])).digest();
  }
  issue(who:Principal,nodeId:string){
    const now=this.now();
    if(!eligible.test(nodeId)||!Number.isSafeInteger(now)||now<0||now>Number.MAX_SAFE_INTEGER-duration)return;
    const id=randomBytes(16).toString('hex'),secret=randomBytes(32).toString('hex');
    const expiresAt=now+duration,hash=this.digest(id,secret,who,nodeId);
    // Rotation and allow-list check are one statement. An unpaired node never receives a grant.
    const change=this.db.prepare(`INSERT INTO mock_device_grants(tenant,actor,node_id,id,hash,issued_at,expires_at)
      SELECT tenant,actor,node_id,?,?,?,? FROM mock_pair_bindings WHERE tenant=? AND actor=? AND node_id=?
      ON CONFLICT(tenant,actor,node_id) DO UPDATE SET id=excluded.id,hash=excluded.hash,
        issued_at=excluded.issued_at,expires_at=excluded.expires_at`)
      .run(id,hash,now,expiresAt,who.tenant,who.actor,nodeId).changes;
    if(change!==1)return;
    return {nodeId,token:'rdm1.'+id+'.'+secret,expiresAt,mockOnly:true as const};
  }
  authorize(token:string){
    const [,id,secret]=tokenPattern.exec(token)??[];
    if(!id||!secret)return;
    const row=this.db.prepare(`SELECT g.tenant,g.actor,g.node_id AS nodeId,g.issued_at AS issuedAt,g.expires_at AS expiresAt,g.hash
      FROM mock_device_grants g JOIN mock_pair_bindings p ON p.tenant=g.tenant AND p.actor=g.actor AND p.node_id=g.node_id
      WHERE g.id=?`).get(id) as unknown as Grant|undefined;
    const now=this.now();
    if(!row||!Number.isSafeInteger(now)||now<row.issuedAt||now>=row.expiresAt||!(row.hash instanceof Uint8Array)||
      row.hash.length!==32||!timingSafeEqual(row.hash,this.digest(id,secret,row,row.nodeId)))return;
    return {tenant:row.tenant,actor:row.actor,nodeId:row.nodeId};
  }
  close(){this.key.fill(0);}
}
