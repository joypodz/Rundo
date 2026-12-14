import type {DatabaseSync} from 'node:sqlite';
import type {Principal} from '@rundo/protocol/ingress-contract';
import type {Task} from './types.ts';
import type {RuntimePostgres} from './postgres.ts';

export type DeliveryKind='status'|'approval'|'rollback';
export type StatusDeliveryState='reserved'|'sent'|'review';
export type StatusDeliveryPort=Readonly<{
  view(who:Principal,id:string,kind?:DeliveryKind):StatusDeliveryState|undefined|Promise<StatusDeliveryState|undefined>;
  reserve(who:Principal,task:Task):boolean|Promise<boolean>;
  reserveRollback(who:Principal,task:Task):boolean|Promise<boolean>;
  reserveReview(who:Principal,task:Task,now:number):boolean|Promise<boolean>;
  saveApprovalCard(who:Principal,id:string,messageId:string):boolean|Promise<boolean>;
  matchesApprovalCard(who:Principal,id:string,messageId:string):boolean|Promise<boolean>;
  settle(who:Principal,id:string,state:'sent'|'review',kind?:DeliveryKind):void|Promise<void>;
}>;
const table=(prefix:string,kind:DeliveryKind)=>'CREATE TABLE IF NOT EXISTS '+prefix+kind+'_delivery ('+
  'task_id TEXT PRIMARY KEY,state TEXT NOT NULL CHECK(state IN (\'reserved\',\'sent\',\'review\')))';
const deliveryTable=(prefix:string,kind:DeliveryKind)=>prefix+({status:'status_delivery',approval:'approval_delivery',rollback:'rollback_delivery'} as const)[kind];
const migration=(prefix:string)=>(['status','approval','rollback'] as const).map(kind=>table(prefix,kind)).join(';')+
  `;CREATE INDEX IF NOT EXISTS ${prefix}status_review ON ${prefix}status_delivery(task_id) WHERE state='review';`+
  'CREATE TABLE IF NOT EXISTS '+prefix+'approval_card(task_id TEXT PRIMARY KEY,message_id TEXT NOT NULL);';
export const postgresStatusDeliveryMigration=migration('rundo_runtime_');
const vars=(who:Principal,id:string)=>[who.tenant,who.actor,id] as const;

export function sqliteStatusDelivery(db:DatabaseSync):StatusDeliveryPort{
  db.exec(migration('runtime_'));
  return {
    view(who,id,kind='status'){
      const row=db.prepare(`SELECT d.state FROM ${deliveryTable('runtime_',kind)} d JOIN runtime_tasks t ON t.id=d.task_id
        WHERE t.tenant=? AND t.actor=? AND t.id=?`).get(...vars(who,id));
      return row?.state as StatusDeliveryState|undefined;
    },
    reserve(who,task){
      return db.prepare(`INSERT OR IGNORE INTO runtime_status_delivery SELECT id,'reserved' FROM runtime_tasks
        WHERE tenant=? AND actor=? AND id=? AND state=? AND state IN ('cancelled','succeeded','failed')
          AND channel=? AND installation=? AND thread=?`)
        .run(...vars(who,task.id),task.state,task.channel,task.installation,task.thread).changes===1;
    },
    reserveRollback(who,task){
      return db.prepare(`INSERT OR IGNORE INTO runtime_rollback_delivery SELECT t.id,'reserved'
        FROM runtime_tasks t JOIN runtime_approvals a ON a.task_id=t.id
        WHERE t.tenant=? AND t.actor=? AND t.id=? AND t.state IN ('succeeded','failed')
          AND t.external_id IS NOT NULL AND NOT t.cancel_pending AND a.state='approved'
          AND t.channel='feishu' AND t.installation=? AND t.thread=? AND t.driver_id=?`)
        .run(...vars(who,task.id),task.installation,task.thread,task.driverId).changes===1;
    },
    reserveReview(who,task,now){
      if(task.state!=='queued'||task.approval?.state!=='pending')return false;
      return db.prepare(`INSERT OR IGNORE INTO runtime_approval_delivery SELECT t.id,'reserved'
        FROM runtime_tasks t JOIN runtime_approvals a ON a.task_id=t.id
        WHERE t.tenant=? AND t.actor=? AND t.id=? AND t.state='queued' AND t.channel=? AND t.installation=? AND t.thread=?
          AND a.id=? AND a.action_digest=? AND a.state='pending' AND a.expires_at>?`)
        .run(...vars(who,task.id),task.channel,task.installation,task.thread,task.approval.id,task.approval.actionDigest,now).changes===1;
    },
    saveApprovalCard(who,id,messageId){
      return db.prepare(`INSERT OR IGNORE INTO runtime_approval_card SELECT t.id,? FROM runtime_tasks t
        JOIN runtime_approval_delivery d ON d.task_id=t.id WHERE t.tenant=? AND t.actor=? AND t.id=? AND d.state='reserved'`)
        .run(messageId,...vars(who,id)).changes===1;
    },
    matchesApprovalCard(who,id,messageId){
      return Boolean(db.prepare(`SELECT 1 FROM runtime_approval_card c JOIN runtime_tasks t ON t.id=c.task_id
        JOIN runtime_approval_delivery d ON d.task_id=t.id WHERE t.tenant=? AND t.actor=? AND t.id=?
          AND c.message_id=? AND d.state='sent'`).get(...vars(who,id),messageId));
    },
    settle(who,id,state,kind='status'){
      db.prepare(`UPDATE ${deliveryTable('runtime_',kind)} SET state=? WHERE task_id=?
        AND state='reserved' AND EXISTS(SELECT 1 FROM runtime_tasks WHERE tenant=? AND actor=? AND id=?)`)
        .run(state,id,...vars(who,id));
    },
  };
}

export function pgStatusDelivery(db:RuntimePostgres):StatusDeliveryPort{
  return {
    async view(who,id,kind='status'){
      return (await db.query<{state:StatusDeliveryState}>(`SELECT d.state FROM ${deliveryTable('rundo_runtime_',kind)} d JOIN rundo_runtime_tasks t ON t.id=d.task_id
        WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3`,[...vars(who,id)])).rows[0]?.state;
    },
    async reserve(who,task){
      return (await db.query(`INSERT INTO rundo_runtime_status_delivery SELECT id,'reserved' FROM rundo_runtime_tasks
        WHERE tenant=$1 AND actor=$2 AND id=$3 AND state=$4 AND state IN ('cancelled','succeeded','failed')
          AND channel=$5 AND installation=$6 AND thread=$7 ON CONFLICT DO NOTHING RETURNING task_id`,
        [...vars(who,task.id),task.state,task.channel,task.installation,task.thread])).rows.length===1;
    },
    async reserveRollback(who,task){
      return (await db.query(`INSERT INTO rundo_runtime_rollback_delivery SELECT t.id,'reserved'
        FROM rundo_runtime_tasks t JOIN rundo_runtime_approvals a ON a.task_id=t.id
        WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3 AND t.state IN ('succeeded','failed')
          AND t.external_id IS NOT NULL AND NOT t.cancel_pending AND a.state='approved'
          AND t.channel='feishu' AND t.installation=$4 AND t.thread=$5 AND t.driver_id=$6
          ON CONFLICT DO NOTHING RETURNING task_id`,[...vars(who,task.id),task.installation,task.thread,task.driverId])).rows.length===1;
    },
    async reserveReview(who,task,now){
      if(task.state!=='queued'||task.approval?.state!=='pending')return false;
      return (await db.query(`INSERT INTO rundo_runtime_approval_delivery SELECT t.id,'reserved'
        FROM rundo_runtime_tasks t JOIN rundo_runtime_approvals a ON a.task_id=t.id
        WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3 AND t.state='queued' AND t.channel=$4 AND t.installation=$5 AND t.thread=$6
          AND a.id=$7 AND a.action_digest=$8 AND a.state='pending' AND a.expires_at>$9 ON CONFLICT DO NOTHING RETURNING task_id`,
        [...vars(who,task.id),task.channel,task.installation,task.thread,task.approval.id,task.approval.actionDigest,now])).rows.length===1;
    },
    async saveApprovalCard(who,id,messageId){
      return (await db.query(`INSERT INTO rundo_runtime_approval_card SELECT t.id,$4 FROM rundo_runtime_tasks t
        JOIN rundo_runtime_approval_delivery d ON d.task_id=t.id WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3
          AND d.state='reserved' ON CONFLICT DO NOTHING RETURNING task_id`,[...vars(who,id),messageId])).rows.length===1;
    },
    async matchesApprovalCard(who,id,messageId){
      return (await db.query(`SELECT 1 FROM rundo_runtime_approval_card c JOIN rundo_runtime_tasks t ON t.id=c.task_id
        JOIN rundo_runtime_approval_delivery d ON d.task_id=t.id WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3
          AND c.message_id=$4 AND d.state='sent'`,[...vars(who,id),messageId])).rows.length===1;
    },
    async settle(who,id,state,kind='status'){
      await db.query(`UPDATE ${deliveryTable('rundo_runtime_',kind)} SET state=$4 WHERE task_id=$3
        AND state='reserved' AND EXISTS(SELECT 1 FROM rundo_runtime_tasks WHERE tenant=$1 AND actor=$2 AND id=$3)`,
        [...vars(who,id),state]);
    },
  };
}
