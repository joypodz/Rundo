import {liveCardsMigration,sqliteLiveCards,postgresLiveCards} from './feishu-live-cards.ts';
export type {LiveCards,LiveCardClaim} from './feishu-live-cards.ts';
import type {DatabaseSync} from 'node:sqlite';
import type {Principal} from '@rundo/protocol';
import type {RuntimePostgres} from './postgres.ts';
import type {RuntimeExternalSources} from './types.ts';

export type IntakeAvailability='accepted'|'local_unavailable';
export const intakeReceiptTtl=300_000;
import {originChannels} from '@rundo/core';
export const runtimeIntakeChannels=originChannels;
type Channel=(typeof runtimeIntakeChannels)[number];
export type IntakeReceipt=Readonly<{id:string;tenant:string;channel:Channel;installation:string;thread:string;availability:IntakeAvailability}>;
type Settlement='sent'|'review';
export const intakeReceiptsMigration=(prefix:'runtime_'|'rundo_runtime_')=>`
  CREATE TABLE IF NOT EXISTS ${prefix}intake_receipts(
    task_id text PRIMARY KEY REFERENCES ${prefix}tasks(id) ON DELETE CASCADE,
    availability text NOT NULL CHECK(availability IN ('accepted','local_unavailable')),
    expires_at bigint NOT NULL,
    state text NOT NULL CHECK(state IN ('pending','reserved','sent','review'))
  );
  CREATE INDEX IF NOT EXISTS ${prefix}intake_pending ON ${prefix}intake_receipts(expires_at,task_id) WHERE state='pending';
  ${liveCardsMigration(prefix)}
`;
const target=(who:Principal,sources:RuntimeExternalSources,now:number)=>
  [who.tenant,who.actor,sources.slack??null,sources.feishu??null,sources.telegram??null,sources.dingtalk??null,now] as const;

export function sqliteIntakeReceipts(db:DatabaseSync){
  return {
    liveCards:sqliteLiveCards(db),
    take(who:Principal,sources:RuntimeExternalSources,now:number){
      // Write the reservation before contacting the provider. A crashed/uncertain send is never resubmitted.
      const reserved=db.prepare(`UPDATE runtime_intake_receipts SET state='reserved' WHERE task_id=(
        SELECT n.task_id FROM runtime_intake_receipts n JOIN runtime_tasks t ON t.id=n.task_id
        WHERE t.tenant=? AND t.actor=? AND ((t.channel='slack' AND t.installation=?) OR
          (t.channel='feishu' AND t.installation=?) OR (t.channel='telegram' AND t.installation=?) OR (t.channel='dingtalk' AND t.installation=?))
          AND n.expires_at>? AND n.state='pending' ORDER BY n.expires_at,n.task_id LIMIT 1
      ) AND state='pending' RETURNING task_id,availability`).get(...target(who,sources,now));
      if(!reserved||typeof reserved.task_id!=='string')return;
      return db.prepare(`SELECT t.id,t.tenant,t.channel,t.installation,t.thread,n.availability
        FROM runtime_tasks t JOIN runtime_intake_receipts n ON n.task_id=t.id
        WHERE t.tenant=? AND t.actor=? AND t.id=? AND n.state='reserved'`)
        .get(who.tenant,who.actor,reserved.task_id) as IntakeReceipt|undefined;
    },
    settle(who:Principal,id:string,state:Settlement){
      db.prepare(`UPDATE runtime_intake_receipts SET state=? WHERE task_id=? AND state='reserved'
          AND EXISTS(SELECT 1 FROM runtime_tasks WHERE tenant=? AND actor=? AND id=?)`)
        .run(state,id,who.tenant,who.actor,id);
    },
  };
}

export function postgresIntakeReceipts(db:RuntimePostgres){
  return {
    liveCards:postgresLiveCards(db),
    async take(who:Principal,sources:RuntimeExternalSources,now:number){
      const {rows}=await db.query<IntakeReceipt>(`WITH next_receipt AS (
        SELECT t.id,t.tenant,t.channel,t.installation,t.thread,n.availability
        FROM rundo_runtime_intake_receipts n JOIN rundo_runtime_tasks t ON t.id=n.task_id
        WHERE t.tenant=$1 AND t.actor=$2 AND ((t.channel='slack' AND t.installation=$3) OR
          (t.channel='feishu' AND t.installation=$4) OR (t.channel='telegram' AND t.installation=$5) OR (t.channel='dingtalk' AND t.installation=$6))
          AND n.expires_at>$7 AND n.state='pending' ORDER BY n.expires_at,n.task_id LIMIT 1 FOR UPDATE OF n SKIP LOCKED
        ) UPDATE rundo_runtime_intake_receipts r SET state='reserved' FROM next_receipt p
          WHERE r.task_id=p.id AND r.state='pending' RETURNING p.*`,[...target(who,sources,now)]);
      return rows[0];
    },
    async settle(who:Principal,id:string,state:Settlement){
      await db.query(`UPDATE rundo_runtime_intake_receipts SET state=$4 WHERE task_id=$3 AND state='reserved'
        AND EXISTS(SELECT 1 FROM rundo_runtime_tasks WHERE tenant=$1 AND actor=$2 AND id=$3)`,[who.tenant,who.actor,id,state]);
    },
  };
}
