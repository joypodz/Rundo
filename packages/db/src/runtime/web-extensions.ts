import type {DatabaseSync} from 'node:sqlite';
import {webExtensionCommand,webPackageId,type Principal,type WebExtensionCommand} from '@rundo/protocol';
import type {AcpEnrollment} from './acp-selection.ts';
import {catalogPage,changePackage,decodePackage,installFields,maxPackages,maxPinned,packageColumns,packageOrder,
  pageJoin,pageMigration,pageSize,stale,webRevision,webScope,
  type CatalogMode,type PackageRow} from './web-catalog.ts';

export function sqliteWebExtensions(db:DatabaseSync,registration:AcpEnrollment){
  db.exec(`CREATE TABLE IF NOT EXISTS runtime_web_catalog(
    scope TEXT PRIMARY KEY,version INTEGER NOT NULL CHECK(version>=0 AND version<2147483647)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS runtime_web_extensions(
    scope TEXT NOT NULL,id TEXT NOT NULL,manifest TEXT NOT NULL,choices TEXT NOT NULL,enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),
    PRIMARY KEY(scope,id)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS runtime_web_enabled ON runtime_web_extensions(scope,id) WHERE enabled=1;
  ${pageMigration('runtime_')}`);
  const select=`SELECT ${packageColumns} FROM runtime_web_extensions p ${pageJoin('runtime_')} WHERE p.scope=?`;
  // The first page is contained in the ordinary prefix plus the pins.
  // Seek in the covering index before loading any large manifests.
  const menu=db.prepare(`SELECT ${packageColumns} FROM runtime_web_extensions p ${pageJoin('runtime_')}
    WHERE p.scope=:scope AND p.enabled=1 AND p.id IN (
      SELECT id FROM (
        SELECT id FROM runtime_web_extensions WHERE scope=:scope AND id>:cursor AND enabled=1
        ORDER BY id LIMIT :size
      ) UNION SELECT id FROM runtime_web_page_state WHERE scope=:scope AND id>:cursor AND pinned=1
    ) ORDER BY ${packageOrder('menu')} LIMIT :size`);
  const version=db.prepare('SELECT version FROM runtime_web_catalog WHERE scope=?');
  const revision=(scope:string)=>webRevision(scope,Number(version.get(scope)?.version??0));
  function transaction<T>(operation:()=>T,write=false){
    db.exec(write?'BEGIN IMMEDIATE':'BEGIN');
    try{const result=operation();db.exec('COMMIT');return result;}
    catch(e){db.exec('ROLLBACK');throw e;}
  }
  function get(scope:string,id:string){
    return db.prepare(select+' AND p.id=?')
      .get(scope,webPackageId.parse(id)) as PackageRow|undefined;
  }
  function list(who:Principal,mode:CatalogMode,after?:string){
    const scope=webScope(who,registration);
    return transaction(()=>{
      const cursor=after?webPackageId.parse(after):'',limit=pageSize(mode)+1;
      const rows=mode==='menu'?menu.all({scope,cursor,size:limit}):db.prepare(`${select} AND p.id>?
        ${mode==='manage'?'':'AND p.enabled=1'}
        ${mode==='inputs'?`AND EXISTS(SELECT 1 FROM json_each(p.manifest,'$.actions') a
          WHERE json_extract(a.value,'$.alsoIn')='task.input')`:''}
        ORDER BY ${packageOrder(mode)} LIMIT ?`)
        .all(scope,cursor,limit);
      return catalogPage(rows as unknown as PackageRow[],mode,revision(scope));
    });
  }
  function inspect(who:Principal,id:string){
    const scope=webScope(who,registration);
    return transaction(()=>({revision:revision(scope),...decodePackage(get(scope,id))}));
  }
  function apply(who:Principal,command:WebExtensionCommand){
    const op=webExtensionCommand.parse(command),scope=webScope(who,registration);
    return transaction(()=>{
      if(op.revision!==revision(scope))throw stale();
      if(op.op==='install'){
        if(Number(db.prepare('SELECT COUNT(*) AS n FROM runtime_web_extensions WHERE scope=?').get(scope)?.n)>=maxPackages)throw stale();
        db.prepare('INSERT INTO runtime_web_extensions VALUES(?,?,?,?,1)').run(scope,...installFields(op));
      }else{
        const change=changePackage(op,get(scope,op.id));
        if(change.kind==='invoke')return {revision:op.revision,result:change.result};
        if(change.kind==='remove'){
          db.prepare('DELETE FROM runtime_web_page_state WHERE scope=? AND id=?').run(scope,op.id);
          db.prepare('DELETE FROM runtime_web_extensions WHERE scope=? AND id=?').run(scope,op.id);
        }else if(change.kind==='page'){
          if(change.reserve&&Number(db.prepare('SELECT count(*) AS n FROM runtime_web_page_state WHERE scope=? AND pinned=1')
            .get(scope)?.n)>=maxPinned)throw stale();
          db.prepare(`INSERT INTO runtime_web_page_state(scope,id,pinned,mask) VALUES(?,?,?,?)
            ON CONFLICT(scope,id) DO UPDATE SET pinned=excluded.pinned,mask=excluded.mask`)
            .run(scope,op.id,change.pinned,change.mask);
        }else{
          if(change.kind==='enabled'&&!change.value)
            db.prepare('UPDATE runtime_web_page_state SET pinned=0 WHERE scope=? AND id=?').run(scope,op.id);
          const field=change.kind==='enabled'?'enabled':'choices';
          db.prepare(`UPDATE runtime_web_extensions SET ${field}=? WHERE scope=? AND id=?`).run(change.value,scope,op.id);
        }
      }
      db.prepare(`INSERT INTO runtime_web_catalog VALUES(?,1) ON CONFLICT(scope) DO UPDATE SET version=version+1`).run(scope);
      return {revision:revision(scope)};
    },op.op!=='invoke');
  }
  return {list,inspect,apply};
}

type SqliteStore=ReturnType<typeof sqliteWebExtensions>;
type Awaitable<T>=T|Promise<T>;
export type WebExtensionStore={
  [K in keyof SqliteStore]:(...args:Parameters<SqliteStore[K]>)=>Awaitable<ReturnType<SqliteStore[K]>>;
};
