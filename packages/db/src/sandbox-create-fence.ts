import type {DatabaseSync} from 'node:sqlite';
import type {SandboxCreateFence,SandboxCreateIntent} from '@rundo/protocol/sandbox';

/** Owns the write transaction; never rely on an outer transaction that might roll back after fetch. */
export function sqliteSandboxCreateFence(db:DatabaseSync):SandboxCreateFence{
  const main=db.prepare('PRAGMA database_list').all().find(row=>row.name==='main');
  const synchronous=Number(db.prepare('PRAGMA main.synchronous').get()?.synchronous);
  const journal=db.prepare('PRAGMA main.journal_mode').get()?.journal_mode;
  if(typeof main?.file!=='string'||!main.file||!(synchronous>=2)||typeof journal!=='string'||['off','memory'].includes(journal))
    throw Error('沙盒创建记录需要持久的 SQLite 配置');
  db.exec(`CREATE TABLE IF NOT EXISTS sandbox_create_intents (
    tenant TEXT NOT NULL, actor TEXT NOT NULL, lease_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    PRIMARY KEY (tenant, actor, lease_id), CHECK (expires_at > created_at)
  ) STRICT`);
  const save=db.prepare(`INSERT INTO sandbox_create_intents
    (tenant, actor, lease_id, idempotency_key, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(tenant, actor, lease_id) DO NOTHING`);
  return Object.freeze({
    reserve({scope,key,createdAt,expiresAt}:SandboxCreateIntent){
      // Starting our own transaction fails safely if the caller tries to nest this write.
      db.exec('BEGIN IMMEDIATE');
      try{
        const changes=save.run(scope.tenant,scope.actor,scope.leaseId,key,createdAt,expiresAt).changes;
        db.exec('COMMIT');
        return Number(changes)===1;
      }catch(error){try{db.exec('ROLLBACK');}catch{/* A failed commit never authorizes a request. */}throw error;}
    },
  });
}
