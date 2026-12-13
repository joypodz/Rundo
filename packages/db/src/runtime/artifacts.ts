import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {Principal} from '@rundo/protocol';
import type {SqliteRuntimeLedger} from './ledger.ts';

export type Artifact=Readonly<{id:string;name:string;sha256:string;bytes:number;text:string}>;
export type NoteInput=Readonly<{id:string;sha256:string;start:number;end:number;comment:string}>;
export type Note=NoteInput & Readonly<{quote:string}>;
export type AcceptedDiff=Readonly<{digest:string;patchId:string;baseId:string;resultSha256:string;text:string}>;
const validBoundary=(text:string,index:number)=>{
  const code=text.charCodeAt(index);
  return !(code>=0xDC00&&code<=0xDFFF);
};
const digest=(text:string)=>createHash('sha256').update(text).digest('hex');

export function sealArtifact(record:Readonly<{name:string;text:string}>){
  if(typeof record.name!=='string'||!/^[-A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(record.name)||
    typeof record.text!=='string'||Buffer.from(record.text).toString('utf8')!==record.text||record.text.includes('\u0000')||
    Buffer.byteLength(record.text)<1||Buffer.byteLength(record.text)>16_384)throw Error('产物超限');
  return {name:record.name,text:record.text,sha256:digest(record.text),bytes:Buffer.byteLength(record.text)};
}
export function sealAnnotation(artifact:Artifact,input:NoteInput):Note{
  const {start,end,comment}=input;
  // Browser selection offsets are UTF-16; reject a range that bisects an astral character.
  if(artifact.sha256!==input.sha256||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||
    start<0||end<=start||end>artifact.text.length||end-start>1600||
    !validBoundary(artifact.text,start)||!validBoundary(artifact.text,end)||
    !artifact.text.slice(start,end).trim()||comment.includes('\u0000')||Buffer.byteLength(comment)<1||
    Buffer.byteLength(comment)>2000||Buffer.from(comment).toString('utf8')!==comment)throw Error('批注范围或版本无效');
  return {...input,quote:artifact.text.slice(start,end)};
}
export function verifyAcceptedDiff(review:AcceptedDiff){
  if(review.text.includes('\u0000')||Buffer.byteLength(review.text)>16_384||
    digest(review.text)!==review.resultSha256)throw Error('已接受变更超限');
}

export class SqliteRuntimeArtifacts{
  readonly #db:DatabaseSync;
  readonly #ledger:SqliteRuntimeLedger;
  constructor(db:DatabaseSync,ledger:SqliteRuntimeLedger){
    this.#db=db;this.#ledger=ledger;
    db.exec(`CREATE TABLE IF NOT EXISTS runtime_artifacts(
      id TEXT PRIMARY KEY,task_id TEXT NOT NULL,name TEXT NOT NULL,sha256 TEXT NOT NULL,bytes INTEGER NOT NULL,text TEXT NOT NULL,
      UNIQUE(task_id,name,sha256)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS runtime_artifact_notes(
      artifact_id TEXT NOT NULL,id TEXT NOT NULL,sha256 TEXT NOT NULL,start INTEGER NOT NULL,end INTEGER NOT NULL,
      comment TEXT NOT NULL,quote TEXT NOT NULL,PRIMARY KEY(artifact_id,id),
      FOREIGN KEY(artifact_id) REFERENCES runtime_artifacts(id) ON DELETE CASCADE
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS runtime_accepted_diffs(
      task_id TEXT NOT NULL,digest TEXT NOT NULL,patch_id TEXT NOT NULL,base_id TEXT NOT NULL,
      result_sha256 TEXT NOT NULL,text TEXT NOT NULL,PRIMARY KEY(task_id,digest)
    ) WITHOUT ROWID;`);
  }
  save(who:Principal,taskId:string,record:Readonly<{name:string;text:string}>){
    if(!this.#ledger.get(who,taskId))return undefined;
    const {name,text,sha256:hash,bytes:size}=sealArtifact(record);
    this.#db.exec('BEGIN IMMEDIATE');
    try{
      const old=this.#db.prepare('SELECT id,name,sha256,bytes FROM runtime_artifacts WHERE task_id=? AND name=? AND sha256=?')
        .get(taskId,name,hash);
      if(old){this.#db.exec('COMMIT');return old as Omit<Artifact,'text'>;}
      const limit=Number(this.#db.prepare('SELECT COUNT(*) AS items FROM runtime_artifacts WHERE task_id=?').get(taskId)?.items);
      if(limit>=16)throw Error('产物数量超限');
      const id=randomUUID();
      this.#db.prepare('INSERT INTO runtime_artifacts VALUES(?,?,?,?,?,?)').run(id,taskId,name,hash,size,text);
      this.#db.exec('COMMIT');return {id,name,sha256:hash,bytes:size};
    }catch(error){this.#db.exec('ROLLBACK');throw error;}
  }
  capsules(who:Principal,driverId:string,workspace?:string){
    return this.#db.prepare(`SELECT f.id,f.task_id AS taskId,f.name,f.sha256,f.bytes FROM runtime_artifacts f
      JOIN runtime_tasks t ON t.id=f.task_id WHERE t.tenant=? AND t.actor=? AND t.driver_id=?
      AND t.channel='web' AND t.installation='runtime' AND f.bytes<=4096
      ${workspace?'AND EXISTS(SELECT 1 FROM runtime_session_nodes n WHERE n.task_id=t.id AND n.workspace=?)':''}
      ORDER BY f.name,f.id LIMIT 40`).all(who.tenant,who.actor,driverId,...(workspace?[workspace]:[])) as unknown as
      (Omit<Artifact,'text'>&Readonly<{taskId:string}>)[];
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
  notes(who:Principal,taskId:string,artifactId:string){
    if(!this.read(who,taskId,artifactId))return undefined;
    return this.#db.prepare(`SELECT id,sha256,start,end,comment,quote FROM runtime_artifact_notes
      WHERE artifact_id=? ORDER BY start,end,id LIMIT 64`).all(artifactId) as unknown as Note[];
  }
  annotate(who:Principal,taskId:string,artifactId:string,input:NoteInput){
    const artifact=this.read(who,taskId,artifactId);
    if(!artifact)return undefined;
    const item=sealAnnotation(artifact,input),{start,end,comment}=item;
    this.#db.exec('BEGIN IMMEDIATE');
    try{
      const previous=this.#db.prepare(`SELECT sha256,start,end,comment FROM runtime_artifact_notes
        WHERE artifact_id=? AND id=?`).get(artifactId,input.id);
      if(previous){
        if(previous.sha256!==input.sha256||previous.start!==start||previous.end!==end||previous.comment!==comment)
          throw Error('该批注标识已用于其他内容');
        this.#db.exec('COMMIT');
        return {item,duplicate:true};
      }
      const count=Number(this.#db.prepare('SELECT COUNT(*) AS items FROM runtime_artifact_notes WHERE artifact_id=?').get(artifactId)?.items);
      if(count>=64)throw Error('批注数量超限');
      this.#db.prepare('INSERT INTO runtime_artifact_notes VALUES(?,?,?,?,?,?,?)')
        .run(artifactId,input.id,input.sha256,start,end,comment,item.quote);
      this.#db.exec('COMMIT');
      return {item,duplicate:false};
    }catch(error){this.#db.exec('ROLLBACK');throw error;}
  }

  acceptDiff(who:Principal,taskId:string,review:AcceptedDiff){
    if(!this.read(who,taskId,review.patchId)||!this.read(who,taskId,review.baseId))return undefined;
    this.#db.exec('BEGIN IMMEDIATE');
    try{
      const existing=this.#db.prepare('SELECT 1 FROM runtime_accepted_diffs WHERE task_id=? AND digest=?').get(taskId,review.digest);
      if(existing){this.#db.exec('COMMIT');return {item:review,duplicate:true};}
      const count=Number(this.#db.prepare('SELECT COUNT(*) AS items FROM runtime_accepted_diffs WHERE task_id=?').get(taskId)?.items);
      if(count>=32)throw Error('已接受变更超限');
      verifyAcceptedDiff(review);
      this.#db.prepare('INSERT INTO runtime_accepted_diffs VALUES(?,?,?,?,?,?)')
        .run(taskId,review.digest,review.patchId,review.baseId,review.resultSha256,review.text);
      this.#db.exec('COMMIT');
      return {item:review,duplicate:false};
    }catch(error){this.#db.exec('ROLLBACK');throw error;}
  }
  acceptedDiffs(who:Principal,taskId:string){
    if(!this.#ledger.get(who,taskId))return undefined;
    // List decision metadata only; a specific immutable snapshot requires its digest.
    return this.#db.prepare(`SELECT digest,patch_id AS patchId,base_id AS baseId,result_sha256 AS resultSha256
      FROM runtime_accepted_diffs WHERE task_id=? ORDER BY digest LIMIT 32`).all(taskId) as unknown as Omit<AcceptedDiff,'text'>[];
  }
  acceptedDiff(who:Principal,taskId:string,key:string){
    if(!this.#ledger.get(who,taskId))return undefined;
    return this.#db.prepare(`SELECT digest,patch_id AS patchId,base_id AS baseId,result_sha256 AS resultSha256,text
      FROM runtime_accepted_diffs WHERE task_id=? AND digest=?`).get(taskId,key) as unknown as AcceptedDiff|undefined;
  }

}
