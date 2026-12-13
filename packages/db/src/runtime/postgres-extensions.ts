import {webExtensionCommand,webPackageId,type Principal,type WebExtensionCommand} from '@rundo/protocol';
import type {AcpEnrollment} from './acp-selection.ts';
import type {RuntimePostgres} from './postgres.ts';
import type {WebExtensionStore} from './web-extensions.ts';
import {catalogPage,changePackage,decodePackage,installFields,maxPackages,maxPinned,packageColumns,packageOrder,
  pageJoin,pageMigration,pageSize,stale,webRevision,webScope,
  type CatalogMode,type PackageRow} from './web-catalog.ts';

export const postgresExtensionMigration=`
CREATE TABLE IF NOT EXISTS rundo_runtime_web_catalog(
  scope text PRIMARY KEY,version integer NOT NULL CHECK(version>=0 AND version<2147483647)
);
CREATE TABLE IF NOT EXISTS rundo_runtime_web_extensions(
  scope text NOT NULL REFERENCES rundo_runtime_web_catalog(scope),id text COLLATE "C" NOT NULL,
  manifest text NOT NULL,choices text NOT NULL,enabled integer NOT NULL CHECK(enabled IN (0,1)),PRIMARY KEY(scope,id)
);
CREATE INDEX IF NOT EXISTS rundo_runtime_web_enabled ON rundo_runtime_web_extensions(scope,id) WHERE enabled=1;
${pageMigration('rundo_runtime_')}`;

/** A single-snapshot read keeps an older menu from accidentally using a
 * newer installation's revision. Only writes contend on the scope row. */
export function postgresWebExtensions(db:RuntimePostgres,registration:AcpEnrollment):WebExtensionStore{
  type Versioned=PackageRow&{version:number};
  async function list(who:Principal,mode:CatalogMode,after?:string){
    const scope=webScope(who,registration);
    const {rows}=await db.query<Versioned>(`SELECT c.version,${packageColumns}
      FROM rundo_runtime_web_catalog c LEFT JOIN rundo_runtime_web_extensions p
      ON p.scope=c.scope AND p.id>$2 ${mode==='manage'?'':'AND p.enabled=1'}
        ${mode==='inputs'?`AND p.manifest::jsonb @> '{"actions":[{"alsoIn":"task.input"}]}'::jsonb`:''}
      ${pageJoin('rundo_runtime_')}
      WHERE c.scope=$1 ORDER BY ${packageOrder(mode)} LIMIT $3`,[scope,after?webPackageId.parse(after):'',pageSize(mode)+1]);
    return catalogPage(rows.filter(r=>r.id!==null),mode,webRevision(scope,rows[0]?.version??0));
  }
  async function inspect(who:Principal,id:string){
    const scope=webScope(who,registration);
    const {rows}=await db.query<Versioned>(`SELECT c.version,${packageColumns}
      FROM rundo_runtime_web_catalog c JOIN rundo_runtime_web_extensions p ON p.scope=c.scope
      ${pageJoin('rundo_runtime_')}
      WHERE c.scope=$1 AND p.id=$2`,[scope,webPackageId.parse(id)]);
    const row=rows[0];
    if(!row)throw stale();
    return {revision:webRevision(scope,row.version),...decodePackage(row)};
  }
  async function apply(who:Principal,command:WebExtensionCommand){
    const scope=webScope(who,registration),op=webExtensionCommand.parse(command);
    return db.transaction(async tx=>{
      if(op.op==='install')await tx.query(
        'INSERT INTO rundo_runtime_web_catalog VALUES($1,0) ON CONFLICT DO NOTHING',[scope]);
      const lock=op.op==='invoke'?'SHARE':'UPDATE';
      const version=(await tx.query<{version:number}>(
        `SELECT version FROM rundo_runtime_web_catalog WHERE scope=$1 FOR ${lock}`,[scope])).rows[0]?.version;
      if(version===undefined||op.revision!==webRevision(scope,version))throw stale();
      if(op.op==='install'){
        const count=(await tx.query<{n:number}>(
          'SELECT count(*)::int AS n FROM rundo_runtime_web_extensions WHERE scope=$1',[scope])).rows[0];
        if(!count||count.n>=maxPackages)throw stale();
        await tx.query('INSERT INTO rundo_runtime_web_extensions VALUES($1,$2,$3,$4,1)',[scope,...installFields(op)]);
      }else{
        const {rows}=await tx.query<PackageRow>(
          `SELECT ${packageColumns} FROM rundo_runtime_web_extensions p ${pageJoin('rundo_runtime_')}
           WHERE p.scope=$1 AND p.id=$2`,[scope,op.id]);
        const change=changePackage(op,rows[0]);
        if(change.kind==='invoke')return {revision:op.revision,result:change.result};
        if(change.kind==='remove')await tx.query('DELETE FROM rundo_runtime_web_extensions WHERE scope=$1 AND id=$2',[scope,op.id]);
        else if(change.kind==='page'){
          if(change.reserve){
            const count=(await tx.query<{n:number}>(
              'SELECT count(*)::int AS n FROM rundo_runtime_web_page_state WHERE scope=$1 AND pinned=1',[scope])).rows[0];
            if(!count||count.n>=maxPinned)throw stale();
          }
          await tx.query(`INSERT INTO rundo_runtime_web_page_state(scope,id,pinned,mask) VALUES($1,$2,$3,$4)
            ON CONFLICT(scope,id) DO UPDATE SET pinned=excluded.pinned,mask=excluded.mask`,[scope,op.id,change.pinned,change.mask]);
        }else{
          if(change.kind==='enabled'&&!change.value)
            await tx.query('UPDATE rundo_runtime_web_page_state SET pinned=0 WHERE scope=$1 AND id=$2',[scope,op.id]);
          const field=change.kind==='enabled'?'enabled':'choices';
          await tx.query(`UPDATE rundo_runtime_web_extensions SET ${field}=$3 WHERE scope=$1 AND id=$2`,[scope,op.id,change.value]);
        }
      }
      await tx.query('UPDATE rundo_runtime_web_catalog SET version=version+1 WHERE scope=$1',[scope]);
      return {revision:webRevision(scope,version+1)};
    });
  }
  return {list,inspect,apply};
}
