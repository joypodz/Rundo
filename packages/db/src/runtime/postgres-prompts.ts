import {postgresOperatorControlMigration} from './controls-ddl.ts';
import {createHash} from 'node:crypto';
import type {LocalRegistration} from '@rundo/core';
import type {Principal} from '@rundo/protocol';
import type {RuntimePostgres} from './postgres.ts';

type Query=Pick<RuntimePostgres,'query'>;
export type PgPromptHost=LocalRegistration&Readonly<{current():boolean;registered?():boolean}>;
export const pgPromptMigration=`
${postgresOperatorControlMigration};
CREATE TABLE IF NOT EXISTS rundo_runtime_local_prompts(
  task_id text PRIMARY KEY REFERENCES rundo_runtime_tasks(id) ON DELETE CASCADE,
  workspace text NOT NULL,revision text NOT NULL CHECK(length(revision)=64),
  permit boolean NOT NULL DEFAULT false,spent boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS rundo_runtime_ready_registration ON rundo_runtime_local_prompts(revision,workspace,task_id) WHERE NOT spent;
CREATE OR REPLACE FUNCTION rundo_runtime_check_prompt_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state='queued' AND NEW.state='submitting' AND EXISTS(
    SELECT 1 FROM rundo_runtime_local_prompts p WHERE p.task_id=OLD.id AND (NOT p.permit OR p.spent))
    THEN RETURN NULL;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS rundo_runtime_local_prompt_gate ON rundo_runtime_tasks;
CREATE TRIGGER rundo_runtime_local_prompt_gate BEFORE UPDATE OF state ON rundo_runtime_tasks
  FOR EACH ROW EXECUTE FUNCTION rundo_runtime_check_prompt_claim();
CREATE TABLE IF NOT EXISTS rundo_runtime_incomplete_output(
  task_id text NOT NULL REFERENCES rundo_runtime_tasks(id) ON DELETE CASCADE,
  external_id text NOT NULL,PRIMARY KEY(task_id,external_id)
);`;

export function pgStartDigest(who:Principal,id:string,driver:string,text:string,gate:string,
  context?:Readonly<{workspace:string;revision:string;expiresAt:number;
    channel:string;installation:string;thread:string;messageId:string}>){
  const fields=context?['start',who.tenant,who.actor,id,driver,text,gate,context.workspace,'direct',null,
    'registered-prompt/v1',context.revision,context.expiresAt,context.channel,context.installation,context.thread,context.messageId]:
    [id+'-start',who.tenant,who.actor,driver,text,gate];
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}
/** Lock the same controls row as pause/resume, even before its first edit.
 * Call after the ledger clock and the task row. No second connection in this transaction. */
export async function pgStartsAllowed(tx:Query,who:Principal){
  const params=[who.tenant,who.actor];
  await tx.query(`INSERT INTO rundo_runtime_operator_controls VALUES($1,$2,0,0,'[]') ON CONFLICT DO NOTHING`,params);
  return (await tx.query<{pause_starts:number}>(`SELECT pause_starts FROM rundo_runtime_operator_controls
    WHERE tenant=$1 AND actor=$2 FOR SHARE`,params)).rows[0]?.pause_starts===0;
}
export async function pgPrompt(tx:Query,who:Principal,id:string){
  return (await tx.query<{workspace:string;configurationRevision:string;spent:boolean}>(`
    SELECT p.workspace,p.revision AS "configurationRevision",p.spent
    FROM rundo_runtime_local_prompts p JOIN rundo_runtime_tasks t ON t.id=p.task_id
    JOIN rundo_runtime_task_workspaces w ON w.task_id=t.id AND w.workspace=p.workspace
    WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3`,[who.tenant,who.actor,id])).rows[0];
}
export async function pgHasRegistration(tx:Query,who:Principal,id:string,host?:PgPromptHost){
  if(!host||host.tenant!==who.tenant||host.actor!==who.actor||!(host.registered?.()??host.current()))return false;
  return (await tx.query(`SELECT 1 FROM rundo_runtime_tasks t
    JOIN rundo_runtime_task_workspaces w ON w.task_id=t.id AND w.workspace=$4
    LEFT JOIN rundo_runtime_local_prompts p ON p.task_id=t.id
    LEFT JOIN rundo_runtime_acp_selections s ON s.task_id=t.id
    WHERE t.tenant=$1 AND t.actor=$2 AND t.id=$3 AND t.driver_id='local-acp' AND (
      (p.workspace=w.workspace AND p.revision=$5 AND s.task_id IS NULL) OR
      (s.revision=$5 AND p.task_id IS NULL))`,
    [who.tenant,who.actor,id,host.workspace,host.configurationRevision])).rows.length===1;
}
