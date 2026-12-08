import type {DatabaseSync} from 'node:sqlite';
import type {Principal} from '@rundo/protocol/ingress-contract';
import type {Task} from './runtime-types.ts';
import type {RuntimePostgres} from './postgres-runtime.ts';

export type StatusDeliveryState='reserved'|'sent'|'review';
export type StatusDeliveryPort=Readonly<{
  view(who:Principal,id:string):StatusDeliveryState|undefined|Promise<StatusDeliveryState|undefined>;
  reserve(who:Principal,task:Task):boolean|Promise<boolean>;
  settle(who:Principal,id:string,state:'sent'|'review'):void|Promise<void>;
}>;
const table=(prefix:string)=>'CREATE TABLE IF NOT EXISTS '+prefix+'status_delivery ('+
  'task_id TEXT PRIMARY KEY,state TEXT NOT NULL CHECK(state IN (\'reserved\',\'sent\',\'review\')))';
export const postgresStatusDeliveryMigration=table('rundo_runtime_')+';';
const vars=(who:Principal,id:string)=>[who.tenant,who.actor,id] as const;

export function sqliteStatusDelivery(db:DatabaseSync):StatusDeliveryPort{
  db.exec(table('runtime_'));
  return {
    view(who,id){
      const row=db.prepare(`SELECT d.state FROM runtime_status_delivery d JOIN runtime_tasks t ON t.id=d.task_id
        WHERE t.tenant=? AND t.actor=? AND t.id=?`).get(...vars(who,id));
      return row?.state as StatusDeliveryState|undefined;
    },
    reserve(who,task){
      return db.prepare(`INSERT OR IGNORE INTO runtime_status_delivery SELECT id,'reserved' FROM runtime_tasks
        WHERE tenant=? AND actor=? AND id=? AND state=? AND state IN ('cancelled','succeeded','failed')
          AND channel=? AND installation=? AND thread=?`)
        .run(...vars(who,task.id),task.state,task.channel,task.installation,task.thread).changes===1;
    },
    settle(who,id,state){
      db.prepare(`UPDATE runtime_status_delivery SET state=? WHERE task_id=?
        AND state='reserved' AND EXISTS(SELECT 1 FROM runtime_tasks WHERE tenant=? AND actor=? AND id=?)`)
        .run(state,id,...vars(who,id));
    },
  };
}

export function pgStatusDelivery(db:RuntimePostgres):StatusDeliveryPort{
  return {
    async view(who,id){
      return (await db.query<{state:StatusDeliveryState}>(`SELECT d.state FROM rundo_runtime_status_delivery d JOIN rundo_runtime_tasks t ON t.id=d.task_id
        WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3`,[...vars(who,id)])).rows[0]?.state;
    },
    async reserve(who,task){
      return (await db.query(`INSERT INTO rundo_runtime_status_delivery SELECT id,'reserved' FROM rundo_runtime_tasks
        WHERE tenant=$1 AND actor=$2 AND id=$3 AND state=$4 AND state IN ('cancelled','succeeded','failed')
          AND channel=$5 AND installation=$6 AND thread=$7 ON CONFLICT DO NOTHING RETURNING task_id`,
        [...vars(who,task.id),task.state,task.channel,task.installation,task.thread])).rows.length===1;
    },
    async settle(who,id,state){
      await db.query(`UPDATE rundo_runtime_status_delivery SET state=$4 WHERE task_id=$3
        AND state='reserved' AND EXISTS(SELECT 1 FROM rundo_runtime_tasks WHERE tenant=$1 AND actor=$2 AND id=$3)`,
        [...vars(who,id),state]);
    },
  };
}
