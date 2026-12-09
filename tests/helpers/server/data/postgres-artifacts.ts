import {createHash,randomUUID} from 'node:crypto';
import {MockArtifact,type Principal} from '../../protocol/preview.ts';
import {Conflict} from './index.ts';
import type {Queryable} from '../../../../packages/db/src/postgres/queryable.ts';

export const postgresArtifactMigration=`
  ALTER TABLE rundo_tasks ADD COLUMN IF NOT EXISTS artifact_slots integer NOT NULL DEFAULT 0
    CHECK(artifact_slots BETWEEN 0 AND 8);
  CREATE TABLE IF NOT EXISTS rundo_artifacts (
    id text PRIMARY KEY,task_id text NOT NULL REFERENCES rundo_tasks(id),request_id text NOT NULL,
    name text NOT NULL,text text NOT NULL,bytes integer NOT NULL CHECK(bytes BETWEEN 1 AND 16384),
    fingerprint text NOT NULL,UNIQUE(task_id,request_id)
  );
`;

export class PostgresArtifacts {
  private readonly database:Queryable;
  constructor(database:Queryable){this.database=database;}
  async writeMockArtifact(who:Principal,id:string,value:MockArtifact){
    const input=MockArtifact.parse(value),digest=createHash('sha256').update(JSON.stringify([input.name,input.text])).digest('hex');
    const bind=[who.tenant,who.actor,id] as const;
    const existing=async()=>{
      const {rows}=await this.database.query<{id:string;fingerprint:string}>(`
        SELECT x.id,x.fingerprint FROM rundo_artifacts x JOIN rundo_tasks t ON t.id=x.task_id
        WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3 AND x.request_id=$4 AND NOT t.external_source
      `,[...bind,input.requestId]);
      const row=rows[0];
      if(row&&row.fingerprint!==digest)throw new Conflict('产物请求标识已被用于其他内容');
      return row?{ref:'artifact://'+row.id,duplicate:true}:undefined;
    };
    const prior=await existing();
    if(prior)return prior;
    const artifactId=randomUUID();
    try{
      // Updating the task row reserves a slot; a concurrent duplicate rolls back that reservation.
      const saved=await this.database.query<{id:string}>(`
        WITH slot AS (UPDATE rundo_tasks SET artifact_slots=artifact_slots+1
          WHERE tenant=$1 AND actor=$2 AND id=$3 AND NOT external_source AND artifact_slots<8 RETURNING id)
        INSERT INTO rundo_artifacts SELECT $5,id,$4,$6,$7,$8,$9 FROM slot RETURNING id
      `,[...bind,input.requestId,artifactId,input.name,input.text,Buffer.byteLength(input.text),digest]);
      if(saved.rows[0])return {ref:'artifact://'+artifactId,duplicate:false};
    }catch(error){
      if(!error||typeof error!=='object'||!('code' in error)||error.code!=='23505')throw error;
      const duplicate=await existing();
      if(duplicate)return duplicate;
      throw error;
    }
    const duplicate=await existing();
    if(duplicate)return duplicate;
    const visible=await this.database.query(`SELECT 1 FROM rundo_tasks WHERE tenant=$1 AND actor=$2 AND id=$3 AND NOT external_source`,[...bind]);
    if(!visible.rows.length)return undefined;
    throw new Conflict('任务的本地产物数已达上限');
  }
  async mockArtifacts(who:Principal,id:string){
    const bind=[who.tenant,who.actor,id];
    const visible=await this.database.query('SELECT 1 FROM rundo_tasks WHERE tenant=$1 AND actor=$2 AND id=$3',bind);
    if(!visible.rows.length)return undefined;
    return (await this.database.query(`
      SELECT 'artifact://'||x.id AS ref,x.name,x.bytes FROM rundo_artifacts x JOIN rundo_tasks t ON t.id=x.task_id
      WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3 ORDER BY x.id
    `,bind)).rows;
  }
  async readMockArtifact(who:Principal,id:string){
    return (await this.database.query<{name:string;text:string}>(`
      SELECT x.name,x.text FROM rundo_artifacts x JOIN rundo_tasks t ON t.id=x.task_id
      WHERE t.tenant=$1 AND t.actor=$2 AND x.id=$3
    `,[who.tenant,who.actor,id])).rows[0];
  }
}
