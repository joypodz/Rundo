import {createHash} from 'node:crypto';
import {lstat,mkdir,open,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {TunnelCommand} from './sse-post-client.ts';
import type {OutboxCheckpoint} from './tunnel-outbox.ts';

export type WatchCheckpoint=Readonly<{command:TunnelCommand;running:boolean;until:number}>;
export type RelayCheckpoint=Readonly<{lastCommand:number;commandInFlight:boolean;outbox:OutboxCheckpoint;watching:readonly WatchCheckpoint[]}>;
export type RelayJournal=Readonly<{previous:RelayCheckpoint|undefined;save(state:RelayCheckpoint):void}>;
const invalid=()=>Error('设备中继本地恢复记录不可用或存在未确认操作');
const missing=(error:unknown)=>error instanceof Error&&'code' in error&&error.code==='ENOENT';
const exists=(error:unknown)=>error instanceof Error&&'code' in error&&error.code==='EEXIST';

/** Scope state to this configuration and lease. Only the current user's private sidecar is used. */
export async function openRelayJournal(configPath:string,scope:string){
  const uid=process.getuid?.();
  if(uid===undefined)throw invalid();
  const directory=configPath+'.state';
  try{await mkdir(directory,{mode:0o700});}catch(error){if(!exists(error))throw error;}
  const dir=await lstat(directory);
  if(!dir.isDirectory()||dir.uid!==uid||(dir.mode&0o077)!==0||await realpath(directory)!==directory)throw invalid();
  const path=join(directory,'relay.sqlite');
  for(const suffix of ['','-journal','-wal','-shm']){
    try{
      const file=await lstat(path+suffix);
      if(!file.isFile()||file.uid!==uid||(file.mode&0o077)!==0||file.nlink!==1)throw invalid();
    }catch(error){if(!missing(error))throw error;}
  }
  try{await (await open(path,'wx',0o600)).close();}catch(error){if(!exists(error))throw error;}
  const db=new DatabaseSync(path,{timeout:1500});
  try{
    db.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=EXTRA;
      CREATE TABLE IF NOT EXISTS recovery (id INTEGER PRIMARY KEY CHECK(id=1),scope TEXT NOT NULL,revision INTEGER NOT NULL,state TEXT NOT NULL)`);
    const key=createHash('sha256').update(scope).digest('hex');
    const row=db.prepare('SELECT scope,revision,state FROM recovery WHERE id=1').get();
    if(row&&(row.scope!==key||typeof row.state!=='string'||Buffer.byteLength(row.state)>128*1024||
      typeof row.revision!=='number'||!Number.isSafeInteger(row.revision)||row.revision<1))throw invalid();
    let revision=Number(row?.revision??0);
    const previous=row?JSON.parse(String(row.state)) as RelayCheckpoint:undefined;
    if(row&&(!previous||typeof previous!=='object'))throw invalid();
    return {
      previous,
      save(state:RelayCheckpoint){
        const encoded=JSON.stringify(state);
        if(Buffer.byteLength(encoded)>128*1024||revision>=Number.MAX_SAFE_INTEGER)throw invalid();
        // Compare-and-swap fences a concurrent relay before it is allowed to call the local runtime.
        const saved=revision===0?db.prepare('INSERT OR IGNORE INTO recovery VALUES(1,?,1,?)').run(key,encoded):
          db.prepare('UPDATE recovery SET revision=revision+1,state=? WHERE id=1 AND scope=? AND revision=?').run(encoded,key,revision);
        if(saved.changes!==1)throw invalid();
        revision++;
      },
      close(){db.close();},
    };
  }catch(error){db.close();throw error;}
}
