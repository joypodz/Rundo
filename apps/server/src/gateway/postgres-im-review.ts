import {createHash} from 'node:crypto';
import {z} from 'zod';
import {pgImAssociationReview,type RuntimePostgres} from '@rundo/db/postgres-runtime';
import type {Principal} from '@rundo/protocol';
import type {RuntimeChannelRegistration} from './channel-intake.ts';
import {ImAssociationWorkspace} from './im-association.ts';

export const PgImReviewConfig=z.strictObject({generation:z.number().int().min(1).max(2_147_483_646),
  action:z.enum(['attach','activate','deactivate']).default('attach')});
type Setup=RuntimeChannelRegistration&{owner:Principal;driverId:string;source?:Readonly<{workspace:string;configurationRevision:string}>};
const fail=()=>Error('跨 IM 候选的工作区、可信渠道登记或共享版本未确认');
const digest=(v:unknown[])=>createHash('sha256').update(JSON.stringify(v)).digest('hex');

/** A deployment version pins the verified sender/bot/room as well as verifier material.
 * No raw keys, identities or gateway config are written to candidate records. */
export function pgReviewSetup(db:RuntimePostgres,setup:Setup){
  const {source,owner,driverId,slack,feishu}=setup;
  if(!source||!ImAssociationWorkspace.safeParse(source.workspace).success||
    !/^[0-9a-f]{64}$/.test(source.configurationRevision)||!slack||!feishu||
    slack.associationWorkspace!==source.workspace||feishu.associationWorkspace!==source.workspace)throw fail();
  return {workspace:source.workspace,registration:pgImAssociationReview(db,{owner,driverId,workspace:source.workspace,
    slack:{room:slack.channel,installation:'slack-live-'+slack.team+'-'+slack.app,
      revision:digest(['slack/v1',source.configurationRevision,slack.team,slack.app,slack.user,slack.bot,slack.channel,slack.signingSecret])},
    feishu:{room:feishu.chat,installation:'feishu-live-'+feishu.installation,
      revision:digest(['feishu/v1',source.configurationRevision,feishu.installation,feishu.app,feishu.tenant,
        feishu.user,feishu.bot,feishu.chat,feishu.encryptKey,feishu.verificationToken])}})};
}

/** Only the private PostgreSQL launcher performs a generation CAS. Ordinary startup defaults
 * to attach-only; an obsolete activation config can never roll a newer deployment back. */
export async function provisionPgImReview(db:RuntimePostgres,setup:Setup,input:unknown){
  const {registration}=pgReviewSetup(db,setup),{generation,action}=PgImReviewConfig.parse(input);
  const disabled=action==='deactivate';
  if(!await registration.matches(generation,disabled)){
    if(action==='attach'||disabled&&generation===1)throw fail();
    const next=await (disabled?registration.deactivate:registration.activate)(generation-1);
    if(next!==generation&&!await registration.matches(generation,disabled))throw fail();
  }
  return disabled?undefined:generation;
}
