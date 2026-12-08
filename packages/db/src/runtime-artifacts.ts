import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {Principal} from '@rundo/protocol';
import type {SqliteRuntimeLedger} from './runtime-ledger.ts';

type Artifact=Readonly<{id:string;name:string;sha256:string;bytes:number;text:string}>;
const digest=(text:string)=>createHash('sha256').update(text).digest('hex');

export class SqliteRuntimeArtifacts{
  readonly #db:DatabaseSync;
  readonly #ledger:SqliteRuntimeLedger;
  constructor(db:DatabaseSync,ledger:SqliteRuntimeLedger){
    this.#db=db;this.#ledger=ledger;
    db.exec(`CREATE TABLE IF NOT EXISTS runtime_artifacts(
      id TEXT PRIMARY KEY,task_id TEXT NOT NULL,name TEXT NOT NULL,sha256 TEXT NOT NULL,bytes INTEGER NOT NULL,text TEXT NOT NULL,
      UNIQUE(task_id,name,sha256)
    ) WITHOUT ROWID;`);
  }
  save(who:Principal,taskId:string,record:Readonly<{name:string;text:string}>){
    if(!this.#ledger.get(who,taskId))return undefined;
    if(typeof record.name!=='string'||!/^[-A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(record.name)||
      typeof record.text!=='string'||Buffer.byteLength(record.text)<1||Buffer.byteLength(record.text)>16_384)
      throw Error('产物超限');
    const hash=digest(record.text),size=Buffer.byteLength(record.text);
    this.#db.exec('BEGIN IMMEDIATE');
    try{
      const old=this.#db.prepare('SELECT id,name,sha256,bytes FROM runtime_artifacts WHERE task_id=? AND name=? AND sha256=?')
        .get(taskId,record.name,hash);
      if(old){this.#db.exec('COMMIT');return old as Omit<Artifact,'text'>;}
      const limit=Number(this.#db.prepare('SELECT COUNT(*) AS items FROM runtime_artifacts WHERE task_id=?').get(taskId)?.items);
      if(limit>=16)throw Error('产物数量超限');
      const id=randomUUID();
      this.#db.prepare('INSERT INTO runtime_artifacts VALUES(?,?,?,?,?,?)').run(id,taskId,record.name,hash,size,record.text);
      this.#db.exec('COMMIT');return {id,name:record.name,sha256:hash,bytes:size};
    }catch(error){this.#db.exec('ROLLBACK');throw error;}
  }
  list(who:Principal,taskId:string){
    return this.#db.prepare(`SELECT f.id,f.name,f.sha256,f.bytes FROM runtime_artifacts f
      JOIN runtime_tasks t ON t.id=f.task_id WHERE t.tenant=? AND t.actor=? AND t.id=? ORDER BY f.name,f.id LIMIT 16`)
      .all(who.tenant,who.actor,taskId) as unknown as Omit<Artifact,'text'>[];
  }
  read(who:Principal,taskId:string,id:string){
    return this.#db.prepare(`SELECT f.id,f.name,f.sha256,f.bytes,f.text FROM runtime_artifacts f
      JOIN runtime_tasks t ON t.id=f.task_id WHERE t.tenant=? AND t.actor=? AND t.id=? AND f.id=?`)
      .get(who.tenant,who.actor,taskId,id) as unknown as Artifact|undefined;
  }
}
