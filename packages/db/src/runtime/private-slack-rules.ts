import {createHash} from 'node:crypto';
import {slackRuleInstruction,type SlackPrivateRuleRoot} from '@rundo/channels/slack-ingress';
import type {Principal} from '@rundo/protocol';
import type {AcpEnrollment} from './acp-selection.ts';

export const privateSlackRuleDriver='local-acp-slack-rules-v1';
const hash=(input:readonly unknown[])=>createHash('sha256').update(JSON.stringify(input)).digest('hex');
const invalid=()=>Error('Slack 私有规则登记未确认');
export type SlackRuleSlot=Readonly<Principal&AcpEnrollment&{team:string;app:string;user:string;bot:string;channel:string}>;
const id=/^[A-Z0-9]{2,32}$/,workspace=/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,sha=/^[a-f0-9]{64}$/;
const component=(s:unknown)=>typeof s==='string'&&s.length>0&&s.length<=128&&s===s.trim();
/** Identity only: rotating signing/API secrets are neither persisted nor included in hashes. */
export function privateSlackRegistration(slot:SlackRuleSlot){
  if(!component(slot.tenant)||!component(slot.actor)||![slot.team,slot.app,slot.user,slot.bot,slot.channel].every(s=>typeof s==='string'&&id.test(s))||
    typeof slot.workspace!=='string'||slot.workspace==='default'||!workspace.test(slot.workspace)||
    typeof slot.configurationRevision!=='string'||!sha.test(slot.configurationRevision))throw invalid();
  return hash(['rundo/slack-rule-registration/v1',slot.tenant,slot.actor,slot.team,slot.app,slot.user,slot.bot,slot.channel,
    slot.workspace,slot.configurationRevision]);
}
/** Called only with a verified root. The database rechecks the structural source/pin binding;
 * it cannot verify Slack signatures on its own and must never be an unsigned HTTP intake. */
export function privateSlackSource(slot:SlackRuleSlot,who:Principal,request:SlackPrivateRuleRoot){
  const registration=privateSlackRegistration(slot);
  if(typeof request.thread!=='string'||typeof request.messageId!=='string')throw invalid();
  const [room,ts,...rest]=request.thread.split(':');
  if(slot.tenant!==who.tenant||slot.actor!==who.actor||request.installation!=='slack-live-'+slot.team+'-'+slot.app||
    room!==slot.channel||rest.length>0||!ts||!(/^[1-9][0-9]{9,12}\.\d{6}$/).test(ts)||
    !(/^[A-Za-z0-9]{2,48}$/).test(request.messageId)||typeof request.rawText!=='string'||typeof request.instruction!=='string'||
    slackRuleInstruction(request.rawText,slot.bot)!==request.instruction)throw invalid();
  return Object.freeze({registration,inputDigest:hash(['rundo/slack-rule-input/v1',registration,request.installation,
    request.thread,request.messageId,request.rawText])});
}
/** Inert until a SQLite host explicitly enrolls this source. Never a migration for Postgres. */
export const sqlitePrivateSlackRuleMigration=`
CREATE TABLE IF NOT EXISTS runtime_private_slack_rules(
  task_id TEXT PRIMARY KEY REFERENCES runtime_tasks(id) ON DELETE CASCADE,
  raw_text TEXT NOT NULL CHECK(length(CAST(raw_text AS BLOB)) BETWEEN 1 AND 12100),
  registration TEXT NOT NULL CHECK(length(registration)=64),
  input_digest TEXT NOT NULL CHECK(length(input_digest)=64),
  decision_permit INTEGER NOT NULL DEFAULT 0 CHECK(decision_permit IN(0,1)),
  start_permit INTEGER NOT NULL DEFAULT 0 CHECK(start_permit IN(0,1))
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS runtime_private_slack_rule_decision BEFORE UPDATE OF state ON runtime_approvals
WHEN OLD.state='pending' AND NEW.state IN('approved','rejected')
  AND EXISTS(SELECT 1 FROM runtime_tasks WHERE id=OLD.task_id AND driver_id='${privateSlackRuleDriver}')
  AND NOT EXISTS(SELECT 1 FROM runtime_private_slack_rules WHERE task_id=OLD.task_id AND decision_permit=1)
BEGIN SELECT RAISE(ABORT,'private rule decision is not authorized'); END;
CREATE TRIGGER IF NOT EXISTS runtime_private_slack_rule_start BEFORE UPDATE OF state ON runtime_tasks
WHEN OLD.state='queued' AND NEW.state='submitting' AND OLD.driver_id='${privateSlackRuleDriver}'
  AND NOT EXISTS(SELECT 1 FROM runtime_private_slack_rules WHERE task_id=OLD.id AND start_permit=1)
BEGIN SELECT RAISE(IGNORE); END;
`;

export type {SlackPrivateRuleRoot};
export function restorePrivateSlackSource(slot:SlackRuleSlot,who:Principal,t:{installation:string;thread:string;messageId:string},rawText:string){
  const instruction=slackRuleInstruction(rawText,slot.bot);
  return typeof instruction==='string'?privateSlackSource(slot,who,{installation:t.installation,thread:t.thread,messageId:t.messageId,rawText,instruction}):undefined;
}
