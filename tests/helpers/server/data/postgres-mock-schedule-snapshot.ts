import type {Principal} from '../../../../packages/protocol/src/index.ts';
import type {Queryable} from '../../../../packages/db/src/postgres/queryable.ts';

// Explicitly separate from runnable schedules. The preview has no writer or trigger for this table.
export const postgresMockScheduleSnapshotMigration=`
  CREATE TABLE IF NOT EXISTS rundo_mock_schedule_snapshots (
    id uuid PRIMARY KEY,tenant text NOT NULL,actor text NOT NULL,
    mode text NOT NULL CHECK(mode IN ('readonly','observe')),
    state text NOT NULL CHECK(state IN ('scheduled','stopped','complete')),
    issued_runs integer NOT NULL,max_runs integer NOT NULL,
    captured_at bigint NOT NULL,expires_at bigint NOT NULL,
    CHECK(max_runs BETWEEN 1 AND 8 AND issued_runs BETWEEN 0 AND max_runs),
    CHECK(captured_at>=0 AND expires_at>captured_at),
    CHECK(state<>'complete' OR issued_runs=max_runs)
  );
  CREATE INDEX IF NOT EXISTS rundo_mock_schedule_snapshots_owner
    ON rundo_mock_schedule_snapshots(tenant,actor,captured_at DESC,id);
`;

export class PostgresMockScheduleSnapshots{
  private readonly database:Queryable;
  private readonly now:()=>number;
  constructor(database:Queryable,now=Date.now){this.database=database;this.now=now;}
  async list(who:Principal){
    const {rows}=await this.database.query<{id:string;mode:'readonly'|'observe';state:string;issuedRuns:number;maxRuns:number;expired:boolean}>(`
      SELECT id,mode,state,issued_runs AS "issuedRuns",max_runs AS "maxRuns",expires_at<=$3::bigint AS expired
      FROM rundo_mock_schedule_snapshots WHERE tenant=$1 AND actor=$2 AND captured_at<=$3::bigint
      ORDER BY captured_at DESC,id LIMIT 17
    `,[who.tenant,who.actor,this.now()]);
    return {v:1,mockOnly:true,readOnly:true,executable:false,snapshots:rows.slice(0,16),hasMore:rows.length>16};
  }
}
