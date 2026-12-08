import {randomUUID} from 'node:crypto';
import type {DeliveryClaim,DeliverySettlement,Outbox} from '@rundo/channels';
import type {ExternalScope,PreviewReceiptScope,Principal} from '@rundo/protocol/preview';

/** Compatible with an injected PostgreSQL client, without a driver dependency in the local preview. */
export interface Queryable {
  query<Row extends Record<string,unknown>>(sql:string,params:unknown[]):Promise<{rows:Row[]}>;
}

export const postgresOutboxMigration=`
  CREATE TABLE IF NOT EXISTS rundo_outbox (
    id text PRIMARY KEY, task_id text NOT NULL, tenant text NOT NULL, actor text NOT NULL,
    channel text NOT NULL CHECK(channel IN ('github','feishu','slack','telegram')),
    installation text NOT NULL, thread text NOT NULL,
    task_state text NOT NULL CHECK(task_state IN ('succeeded','failed','cancelled')),
    state text NOT NULL DEFAULT 'ready' CHECK(state IN ('ready','leased','sent','blocked','gone','review')),
    due_at bigint NOT NULL, lease_until bigint, token uuid, attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
    receipt text, UNIQUE(tenant,channel,installation,task_id)
  );
  ALTER TABLE rundo_outbox ADD COLUMN IF NOT EXISTS first_attempt_at bigint;
  CREATE INDEX IF NOT EXISTS rundo_outbox_lookup ON rundo_outbox(tenant,channel,installation,state,due_at,id);
`;

export class PostgresOutbox implements Outbox {
  private readonly database:Queryable;
  constructor(database:Queryable){this.database=database;}

  async reviewMockReceipts(who:Principal,thread:string,source:PreviewReceiptScope){
    return (await this.database.query<{id:string;taskId:string;taskState:string;attempts:number}>(`
      SELECT id,task_id AS "taskId",task_state AS "taskState",attempts FROM rundo_outbox
      WHERE tenant=$1 AND actor=$2 AND channel=$3 AND installation=$4 AND thread=$5
        AND state='review' ORDER BY due_at,id LIMIT 50
    `,[who.tenant,who.actor,source.channel,source.installation,thread])).rows;
  }
  async mockReceipts(who:Principal,thread:string,source:PreviewReceiptScope){
    return (await this.database.query<{id:string;taskId:string;state:string}>(`
      SELECT id,task_id AS "taskId",task_state AS state FROM rundo_outbox
      WHERE tenant=$1 AND actor=$2 AND channel=$3 AND installation=$4 AND thread=$5
        AND state='ready' AND attempts=0 ORDER BY due_at,id LIMIT 50
    `,[who.tenant,who.actor,source.channel,source.installation,thread])).rows;
  }
  async ackMockReceipt(who:Principal,thread:string,id:string,source:PreviewReceiptScope){
    const {rows}=await this.database.query<{id:string;duplicate:boolean}>(`
      WITH scoped AS (
        SELECT id,state FROM rundo_outbox WHERE tenant=$1 AND actor=$2 AND channel=$3 AND installation=$4
          AND thread=$5 AND id=$6 AND attempts=0
          AND (state='ready' OR (state='sent' AND receipt=$7)) FOR UPDATE
      ) UPDATE rundo_outbox o SET state='sent',receipt=$7 FROM scoped s WHERE s.id=o.id
        RETURNING o.id,s.state='sent' AS duplicate
    `,[who.tenant,who.actor,source.channel,source.installation,thread,id,'mock-local:'+id]);
    return rows[0];
  }

  async claimDelivery(scope:ExternalScope,now:number,leaseMs:number,maxAttempts:number){
    const {tenant,channel,installation}=scope;
    // Claim one eligible row atomically. A locked candidate does not block another worker.
    const {rows}=await this.database.query<Omit<DeliveryClaim,'firstAttemptAt'>&{firstAttemptAt:string|number|null}>(`
      WITH exhausted AS (
        UPDATE rundo_outbox SET state='review',token=NULL,lease_until=NULL
        WHERE tenant=$1 AND channel=$2 AND installation=$3 AND ((state='leased' AND lease_until<=$4) OR (state='ready' AND due_at<=$4)) AND attempts>=$5
      ), next AS (
        SELECT id FROM rundo_outbox
        WHERE tenant=$1 AND channel=$2 AND installation=$3 AND attempts<$5
          AND ((state='ready' AND due_at<=$4) OR (state='leased' AND lease_until<=$4))
        ORDER BY due_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE rundo_outbox o SET state='leased',token=$6,lease_until=$7,
        first_attempt_at=CASE WHEN o.attempts=0 THEN $4 ELSE o.first_attempt_at END,attempts=o.attempts+1
      FROM next WHERE o.id=next.id
      RETURNING o.id,o.token::text AS token,o.task_id AS "taskId",o.tenant,o.actor,o.channel,o.installation,o.thread,
        o.task_state AS "taskState",o.attempts,o.first_attempt_at AS "firstAttemptAt"
    `,[tenant,channel,installation,now,maxAttempts,randomUUID(),now+leaseMs]);
    const row=rows[0];
    return row?{...row,firstAttemptAt:row.firstAttemptAt===null?undefined:Number(row.firstAttemptAt)}:undefined;
  }

  async settleDelivery(id:string,token:string,settlement:DeliverySettlement){
    // The old token loses authority even when its request returns after a successful reclaim.
    const {rows}=await this.database.query<{id:string}>(`
      UPDATE rundo_outbox SET state=$3,receipt=$4,due_at=COALESCE($5,due_at),lease_until=NULL,token=NULL
      WHERE id=$1 AND token=$2 AND state='leased' RETURNING id
    `,[id,token,settlement.state,settlement.state==='sent'?settlement.receipt:null,
        settlement.state==='ready'?settlement.dueAt:null]);
    return rows.length===1;
  }
}
