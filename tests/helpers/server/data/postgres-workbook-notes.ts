import type {Principal} from '../../../../packages/protocol/src/index.ts';
import {Conflict} from './index.ts';
import type {Queryable} from '../../../../packages/db/src/postgres/queryable.ts';

export const postgresWorkbookNoteMigration=`
  ALTER TABLE rundo_tasks ADD COLUMN IF NOT EXISTS workbook_note_slots integer NOT NULL DEFAULT 0
    CHECK(workbook_note_slots BETWEEN 0 AND 32);
  CREATE TABLE IF NOT EXISTS rundo_workbook_notes (
    task_id text NOT NULL REFERENCES rundo_tasks(id),request_id text NOT NULL,
    workbook_digest text NOT NULL CHECK(workbook_digest ~ '^[a-f0-9]{64}$'),
    cell text NOT NULL CHECK(cell ~ '^[A-P]([1-9]|[1-4][0-9]|50)$'),
    note text NOT NULL CHECK(char_length(note) BETWEEN 1 AND 500),
    PRIMARY KEY(task_id,request_id)
  );
  CREATE INDEX IF NOT EXISTS rundo_workbook_digest ON rundo_workbook_notes(task_id,workbook_digest);
`;
const scope="t.tenant=$1 AND t.actor=$2 AND t.id=$3 AND t.driver_id='preview-mock' AND NOT t.external_source";
const bind=(who:Principal,taskId:string)=>[who.tenant,who.actor,taskId] as const;

export class PostgresWorkbookNotes {
  private readonly database:Queryable;
  constructor(database:Queryable){this.database=database;}
  async mayAnnotateMockWorkbook(who:Principal,taskId:string){
    return (await this.database.query(`SELECT 1 FROM rundo_tasks t WHERE ${scope}`,[...bind(who,taskId)])).rows.length>0;
  }
  async mockWorkbookNotes(who:Principal,taskId:string,digest:string){
    const {rows}=await this.database.query<{cell:string|null;note:string|null}>(`
      SELECT n.cell,n.note FROM rundo_tasks t
      LEFT JOIN rundo_workbook_notes n ON n.task_id=t.id AND n.workbook_digest=$4
      WHERE ${scope} ORDER BY n.cell COLLATE "C",n.request_id COLLATE "C" LIMIT 32
    `,[...bind(who,taskId),digest]);
    return rows.length?rows.flatMap(row=>row.cell!==null&&row.note!==null?[{cell:row.cell,note:row.note}]:[]):undefined;
  }
  async writeMockWorkbookNote(who:Principal,taskId:string,digest:string,input:{requestId:string;cell:string;note:string}){
    const args=[...bind(who,taskId),input.requestId];
    const existing=async()=>{
      const {rows}=await this.database.query<{workbook_digest:string;cell:string;note:string}>(`
        SELECT n.workbook_digest,n.cell,n.note FROM rundo_workbook_notes n JOIN rundo_tasks t ON t.id=n.task_id
        WHERE ${scope} AND n.request_id=$4
      `,args);
      const previous=rows[0];
      if(!previous)return undefined;
      if(previous.workbook_digest!==digest||previous.cell!==input.cell||previous.note!==input.note)
        throw new Conflict('批注请求标识已用于其他内容');
      return {duplicate:true};
    };
    const prior=await existing();
    if(prior)return prior;
    try{
      // The task-row update serializes reservation. A duplicate insert rolls the statement back,
      // including the counter, before the next statement reads the winner.
      const saved=await this.database.query(`
        WITH slot AS (
          UPDATE rundo_tasks t SET workbook_note_slots=workbook_note_slots+1
          WHERE ${scope} AND workbook_note_slots<32 RETURNING id
        )
        INSERT INTO rundo_workbook_notes(task_id,request_id,workbook_digest,cell,note)
        SELECT id,$4,$5,$6,$7 FROM slot RETURNING task_id
      `,[...args,digest,input.cell,input.note]);
      if(saved.rows.length)return {duplicate:false};
    }catch(error){
      if(!error||typeof error!=='object'||!('code' in error)||error.code!=='23505')throw error;
      const duplicate=await existing();
      if(duplicate)return duplicate;
      // The scope might have been revoked while waiting on the unique key.
      if(!await this.mayAnnotateMockWorkbook(who,taskId))return undefined;
      throw error;
    }
    const duplicate=await existing();
    if(duplicate)return duplicate;
    if(!await this.mayAnnotateMockWorkbook(who,taskId))return undefined;
    throw new Conflict('任务已达到本机工作簿批注上限');
  }
}
