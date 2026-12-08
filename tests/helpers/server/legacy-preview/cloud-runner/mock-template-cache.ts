import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {z} from '../../../../../apps/server/test-dependencies.ts';
import {Principal} from '../../../../../apps/server/test-dependencies.ts';

const ref=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/);
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const spec=z.strictObject({
  templateId:ref,agentId:ref,imageDigest:digest,mode:z.literal('readonly'),
  network:z.literal('none'),credentials:z.literal('none'),
});

/** An inert, immutable template cache for Mock cold-start tests; no image build or vendor account. */
export class MockTemplateCache {
  private readonly db:DatabaseSync;
  constructor(db:DatabaseSync){
    this.db=db;
    db.exec(`CREATE TABLE IF NOT EXISTS mock_template_cache(
      tenant TEXT NOT NULL,actor TEXT NOT NULL,configuration_digest TEXT NOT NULL,resolved_id TEXT NOT NULL,
      PRIMARY KEY(tenant,actor,configuration_digest)
    ) WITHOUT ROWID;`);
  }
  resolve(rawWho:unknown,rawSpec:unknown){
    const who=Principal.parse(rawWho),config=spec.parse(rawSpec);
    const fingerprint=createHash('sha256').update(JSON.stringify([
      'rundo/mock-template/v1',who.tenant,who.actor,config.templateId,config.agentId,config.imageDigest,
      config.mode,config.network,config.credentials,
    ])).digest('hex');
    const resolvedId='fixture_template_'+fingerprint.slice(0,32);
    const key=[who.tenant,who.actor,fingerprint] as const;
    // An immutable cache entry is written once per policy scope and configuration.
    const changed=this.db.prepare(`INSERT INTO mock_template_cache
      SELECT ?,?,?,? WHERE (SELECT count(*) FROM mock_template_cache WHERE tenant=? AND actor=?)<32
      ON CONFLICT(tenant,actor,configuration_digest) DO NOTHING`)
      .run(...key,resolvedId,who.tenant,who.actor);
    const row=this.db.prepare('SELECT resolved_id FROM mock_template_cache WHERE tenant=? AND actor=? AND configuration_digest=?')
      .get(...key);
    if(row?.resolved_id!==resolvedId)throw Error('模拟模板配置不可用');
    return {resolvedId,reused:changed.changes===0,mockOnly:true as const};
  }
}
