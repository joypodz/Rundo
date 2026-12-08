import {z} from 'zod';
import type {Principal} from '@rundo/protocol';
import type {DatabaseSync} from 'node:sqlite';
import type {RuntimePostgres} from '@rundo/db/postgres-runtime';

export const OperatorChannel=z.enum(['slack','feishu','telegram']);
export const OperatorControls=z.strictObject({revision:z.number().int().min(0).max(2_147_483_646),
  pauseStarts:z.boolean(),pausedChannels:z.array(OperatorChannel).max(3).refine(channels=>new Set(channels).size===channels.length)});
type Controls=z.infer<typeof OperatorControls>;
type Row={revision:number;pause_starts:number;channels:string};
type Maybe<T>=T|Promise<T>;
export type OperatorControlStore={
  read(who:Principal):Maybe<Controls>;
  save(who:Principal,draft:Controls):Maybe<Controls|undefined>;
};
const initial=():Controls=>({revision:0,pauseStarts:false,pausedChannels:[]});
const decode=(row:Row|undefined):Controls=>row?OperatorControls.parse({revision:row.revision,
  pauseStarts:row.pause_starts===1,pausedChannels:JSON.parse(row.channels)}):initial();
const table=(name:string)=>`CREATE TABLE IF NOT EXISTS ${name}(
  tenant TEXT NOT NULL, actor TEXT NOT NULL, revision INTEGER NOT NULL,
  pause_starts INTEGER NOT NULL CHECK(pause_starts IN (0,1)), channels TEXT NOT NULL,
  PRIMARY KEY(tenant, actor))`;
export const postgresOperatorControlMigration=table('rundo_runtime_operator_controls');
const write=(who:Principal,value:Controls)=>[who.tenant,who.actor,value.revision+1,Number(value.pauseStarts),
  JSON.stringify([...value.pausedChannels].sort()),value.revision] as const;

export function sqliteOperatorControls(db:DatabaseSync):OperatorControlStore{
  db.exec(table('runtime_operator_controls'));
  return {
    read:who=>decode(db.prepare('SELECT revision,pause_starts,channels FROM runtime_operator_controls WHERE tenant=? AND actor=?')
      .get(who.tenant,who.actor) as Row|undefined),
    save(who,draft){
      const row=db.prepare(`INSERT INTO runtime_operator_controls(tenant,actor,revision,pause_starts,channels)
        SELECT ?1,?2,?3,?4,?5 WHERE ?6=0 OR EXISTS(SELECT 1 FROM runtime_operator_controls WHERE tenant=?1 AND actor=?2)
        ON CONFLICT(tenant,actor) DO UPDATE SET revision=excluded.revision,pause_starts=excluded.pause_starts,channels=excluded.channels
          WHERE runtime_operator_controls.revision=?6 RETURNING revision,pause_starts,channels`).get(
        Object.fromEntries(write(who,OperatorControls.parse(draft)).map((entry,index)=>[String(index+1),entry]))) as Row|undefined;
      return row&&decode(row);
    },
  };
}

export function postgresOperatorControls(db:RuntimePostgres):OperatorControlStore{
  let migration:Promise<unknown>|undefined;
  const ensure=()=>migration??=(db.query(postgresOperatorControlMigration).catch(error=>{migration=undefined;throw error;}));
  return {
    async read(who){
      await ensure();
      return decode((await db.query<Row>('SELECT revision,pause_starts,channels FROM rundo_runtime_operator_controls WHERE tenant=$1 AND actor=$2',
        [who.tenant,who.actor])).rows[0]);
    },
    async save(who,draft){
      await ensure();
      const {rows}=await db.query<Row>(`INSERT INTO rundo_runtime_operator_controls(tenant,actor,revision,pause_starts,channels)
        SELECT $1::text,$2::text,$3::integer,$4::integer,$5::text WHERE $6::integer=0 OR EXISTS(
          SELECT 1 FROM rundo_runtime_operator_controls WHERE tenant=$1 AND actor=$2)
        ON CONFLICT(tenant,actor) DO UPDATE SET revision=excluded.revision,pause_starts=excluded.pause_starts,channels=excluded.channels
          WHERE rundo_runtime_operator_controls.revision=$6 RETURNING revision,pause_starts,channels`,[...write(who,OperatorControls.parse(draft))]);
      return rows[0]&&decode(rows[0]);
    },
  };
}
