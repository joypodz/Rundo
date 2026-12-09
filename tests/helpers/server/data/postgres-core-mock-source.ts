import {MockScheduleInstallation,type Principal} from '../../protocol/preview.ts';
import {Conflict,type Ledger} from './index.ts';
import type {Queryable} from '../../../../packages/db/src/postgres/queryable.ts';

type Snapshot=NonNullable<ReturnType<Ledger['mockCoreTreeSnapshot']>>;

/** Scoped metadata-only reader for the isolated Drizzle proof. No application endpoint or source writes. */
export class PostgresMockCoreSource{
  private readonly database:Queryable;
  constructor(database:Queryable){this.database=database;}
  async mockCoreTreeSnapshot(who:Principal,rootId:string):Promise<Snapshot|undefined>{
    const {rows}=await this.database.query<Snapshot[number]&{valid:boolean}>(`
      WITH root AS (
        SELECT t.id FROM rundo_tasks t WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3
          AND t.driver_id='preview-mock' AND NOT t.external_source
          AND t.channel IN ('web','cli','vscode') AND t.installation<>$4
          AND NOT EXISTS(SELECT 1 FROM rundo_task_children c WHERE c.task_id=t.id)
      ), bounded AS (
        SELECT id,NULL::text AS parent,0 AS depth FROM root
        UNION ALL
        SELECT c.task_id,c.parent_id,c.depth FROM rundo_task_children c JOIN root r ON r.id=c.root_id
        ORDER BY depth,id LIMIT 10
      )
      SELECT b.id,b.parent AS "parentId",b.depth,t.state,a.state AS approval,
        (t.tenant=$1 AND t.actor=$2 AND t.driver_id='preview-mock' AND NOT t.external_source
          AND t.channel IN ('web','cli','vscode') AND t.installation<>$4) AS valid,
        (SELECT COALESCE(jsonb_agg(e ORDER BY e.seq),'[]'::jsonb) FROM
          (SELECT seq,kind,state FROM rundo_task_trace WHERE task_id=b.id ORDER BY seq LIMIT 51) e) AS events
      FROM bounded b JOIN rundo_tasks t ON t.id=b.id LEFT JOIN rundo_approvals a ON a.task_id=b.id
      ORDER BY b.depth,b.id
    `,[who.tenant,who.actor,rootId,MockScheduleInstallation]);
    if(!rows.length)return undefined;
    if(rows.length>9||rows.some(row=>!row.valid||row.events.length>50))throw new Conflict('Mock 快照范围无效或超出上限');
    return rows.map(({valid:_valid,...row})=>row);
  }
}
