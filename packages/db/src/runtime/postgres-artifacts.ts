import {randomUUID} from 'node:crypto';
import type {Principal} from '@rundo/protocol';
import type {RuntimePostgres} from './postgres.ts';
import {sealArtifact,sealAnnotation,verifyAcceptedDiff,type Artifact,type Note,type NoteInput,type AcceptedDiff}
  from './artifacts.ts';

type Reader=Pick<RuntimePostgres,'query'>;
type Metadata=Omit<Artifact,'text'>;
type Capsule=Metadata & {taskId:string};
type ImportInput=Readonly<{name:string;text:string}>;
const principal=(who:Principal,id:string)=>[who.tenant,who.actor,id];
const taskScope='t.tenant=$1 AND t.actor=$2 AND t.id=$3';
const artifactFields='a.id,a.name,a.sha256,a.bytes';
const reviewFields='d.digest,d.patch_id AS "patchId",d.base_id AS "baseId",d.result_sha256 AS "resultSha256"';
const noteFields='id,sha256,start_idx AS start,end_idx AS "end",comment,quote';
export const postgresArtifactsMigration=`
CREATE TABLE IF NOT EXISTS rundo_runtime_artifacts (
  id text PRIMARY KEY,task_id text NOT NULL REFERENCES rundo_runtime_tasks(id) ON DELETE CASCADE,
  name text NOT NULL,sha256 text NOT NULL,bytes integer NOT NULL CHECK(bytes BETWEEN 1 AND 16384),text text NOT NULL,
  UNIQUE(task_id,name,sha256),UNIQUE(task_id,id)
);
CREATE TABLE IF NOT EXISTS rundo_runtime_artifact_notes (
  artifact_id text NOT NULL REFERENCES rundo_runtime_artifacts(id) ON DELETE CASCADE,
  id text NOT NULL,sha256 text NOT NULL,start_idx integer NOT NULL,end_idx integer NOT NULL,comment text NOT NULL,quote text NOT NULL,
  PRIMARY KEY(artifact_id,id)
);
CREATE TABLE IF NOT EXISTS rundo_runtime_accepted_diffs (
  task_id text NOT NULL,digest text NOT NULL,patch_id text NOT NULL,base_id text NOT NULL,result_sha256 text NOT NULL,text text NOT NULL,
  PRIMARY KEY(task_id,digest),
  FOREIGN KEY(task_id,patch_id) REFERENCES rundo_runtime_artifacts(task_id,id) ON DELETE CASCADE,
  FOREIGN KEY(task_id,base_id) REFERENCES rundo_runtime_artifacts(task_id,id) ON DELETE CASCADE
);
`;

/** All mutating caps and duplicate checks are serialized on the scoped task row. */
export class PostgresRuntimeArtifacts{
  readonly db:RuntimePostgres;
  constructor(db:RuntimePostgres){this.db=db;}
  async #lock(tx:Reader,who:Principal,taskId:string){
    return (await tx.query('SELECT 1 FROM rundo_runtime_tasks t WHERE '+taskScope+' FOR UPDATE',principal(who,taskId))).rows.length===1;
  }
  async #read(tx:Reader,who:Principal,taskId:string,id:string){
    return (await tx.query<Artifact>(`SELECT ${artifactFields},a.text FROM rundo_runtime_artifacts a
      JOIN rundo_runtime_tasks t ON t.id=a.task_id WHERE ${taskScope} AND a.id=$4`,[...principal(who,taskId),id])).rows[0];
  }
  read(who:Principal,taskId:string,id:string){return this.#read(this.db,who,taskId,id);}
  async list(who:Principal,taskId:string){
    return (await this.db.query<Metadata>(`SELECT ${artifactFields} FROM rundo_runtime_artifacts a
      JOIN rundo_runtime_tasks t ON t.id=a.task_id WHERE ${taskScope} ORDER BY a.name,a.id LIMIT 16`,principal(who,taskId))).rows;
  }
  async capsules(who:Principal,driverId:string,workspace?:string){
    return (await this.db.query<Capsule>(`SELECT ${artifactFields},a.task_id AS "taskId"
      FROM rundo_runtime_artifacts a JOIN rundo_runtime_tasks t ON t.id=a.task_id
      WHERE t.tenant=$1 AND t.actor=$2 AND t.driver_id=$3
        AND t.channel='web' AND t.installation='runtime' AND a.bytes<=4096
        AND ($4::text IS NULL OR EXISTS(SELECT 1 FROM rundo_runtime_task_workspaces w WHERE w.task_id=t.id AND w.workspace=$4))
      ORDER BY a.name,a.id LIMIT 40`,[who.tenant,who.actor,driverId,workspace??null])).rows;
  }
  save(who:Principal,taskId:string,record:ImportInput){
    return this.db.transaction(async tx=>{
      if(!await this.#lock(tx,who,taskId))return undefined;
      const {name,sha256,bytes,text}=sealArtifact(record);
      const old=(await tx.query<Metadata>(`SELECT id,name,sha256,bytes FROM rundo_runtime_artifacts
        WHERE task_id=$1 AND name=$2 AND sha256=$3`,[taskId,name,sha256])).rows[0];
      if(old)return old;
      const count=(await tx.query<{n:number}>(`SELECT COUNT(*)::int AS n FROM rundo_runtime_artifacts WHERE task_id=$1`,[taskId])).rows[0]?.n;
      if(count===undefined||count>=16)throw Error('产物数量超限');
      const id=randomUUID();
      await tx.query('INSERT INTO rundo_runtime_artifacts VALUES($1,$2,$3,$4,$5,$6)',[id,taskId,name,sha256,bytes,text]);
      return {id,name,sha256,bytes};
    });
  }
  async notes(who:Principal,taskId:string,artifactId:string){
    if(!await this.read(who,taskId,artifactId))return undefined;
    return (await this.db.query<Note>(`SELECT ${noteFields} FROM rundo_runtime_artifact_notes
      WHERE artifact_id=$1 ORDER BY start_idx,end_idx,id LIMIT 64`,[artifactId])).rows;
  }
  annotate(who:Principal,taskId:string,artifactId:string,input:NoteInput){
    return this.db.transaction(async tx=>{
      if(!await this.#lock(tx,who,taskId))return undefined;
      const artifact=await this.#read(tx,who,taskId,artifactId);
      if(!artifact)return undefined;
      const item=sealAnnotation(artifact,input);
      const old=(await tx.query<Note>(`SELECT ${noteFields} FROM rundo_runtime_artifact_notes
        WHERE artifact_id=$1 AND id=$2`,[artifactId,item.id])).rows[0];
      if(old){
        if(old.sha256!==item.sha256||old.start!==item.start||old.end!==item.end||old.comment!==item.comment)
          throw Error('该批注标识已用于其他内容');
        return {item,duplicate:true};
      }
      const count=(await tx.query<{n:number}>(`SELECT COUNT(*)::int AS n FROM rundo_runtime_artifact_notes
        WHERE artifact_id=$1`,[artifactId])).rows[0]?.n;
      if(count===undefined||count>=64)throw Error('批注数量超限');
      await tx.query('INSERT INTO rundo_runtime_artifact_notes VALUES($1,$2,$3,$4,$5,$6,$7)',
        [artifactId,item.id,item.sha256,item.start,item.end,item.comment,item.quote]);
      return {item,duplicate:false};
    });
  }
  acceptDiff(who:Principal,taskId:string,item:AcceptedDiff){
    return this.db.transaction(async tx=>{
      if(!await this.#lock(tx,who,taskId)||!await this.#read(tx,who,taskId,item.patchId)||
        !await this.#read(tx,who,taskId,item.baseId))return undefined;
      verifyAcceptedDiff(item);
      const old=(await tx.query<AcceptedDiff>(`SELECT ${reviewFields},d.text FROM rundo_runtime_accepted_diffs d
        WHERE d.task_id=$1 AND d.digest=$2`,[taskId,item.digest])).rows[0];
      if(old){
        if(old.patchId!==item.patchId||old.baseId!==item.baseId||old.resultSha256!==item.resultSha256||old.text!==item.text)
          throw Error('审批快照冲突');
        return {item:old,duplicate:true};
      }
      const count=(await tx.query<{n:number}>(`SELECT COUNT(*)::int AS n FROM rundo_runtime_accepted_diffs
        WHERE task_id=$1`,[taskId])).rows[0]?.n;
      if(count===undefined||count>=32)throw Error('已接受变更超限');
      await tx.query('INSERT INTO rundo_runtime_accepted_diffs VALUES($1,$2,$3,$4,$5,$6)',
        [taskId,item.digest,item.patchId,item.baseId,item.resultSha256,item.text]);
      return {item,duplicate:false};
    });
  }
  async acceptedDiffs(who:Principal,taskId:string){
    return (await this.db.query<Omit<AcceptedDiff,'text'>>(`SELECT ${reviewFields} FROM rundo_runtime_accepted_diffs d
      JOIN rundo_runtime_tasks t ON t.id=d.task_id WHERE ${taskScope} ORDER BY d.digest LIMIT 32`,principal(who,taskId))).rows;
  }
  async acceptedDiff(who:Principal,taskId:string,key:string){
    return (await this.db.query<AcceptedDiff>(`SELECT ${reviewFields},d.text FROM rundo_runtime_accepted_diffs d
      JOIN rundo_runtime_tasks t ON t.id=d.task_id WHERE ${taskScope} AND d.digest=$4`,[...principal(who,taskId),key])).rows[0];
  }
}
