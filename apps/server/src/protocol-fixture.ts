import {createHmac} from 'node:crypto';
import {slackIngress} from '@rundo/channels/slack-ingress';
import {telegramIngress} from '@rundo/channels/telegram-ingress';
import {feishuIngress} from '@rundo/channels/feishu-ingress';
import {ProtocolFixtureSources,type Principal} from '@rundo/protocol';
import type {ControlPlane} from './control-plane.ts';

export function makeProtocolFixture(api:ControlPlane,secret:string){
  const key=Buffer.from(secret,'hex');
  const derive=(name:string)=>createHmac('sha256',key).update('rundo/fixture/'+name+'/v1').digest('hex');
  const signingSecret=derive('slack'),encryptKey=derive('feishu'),verificationToken=derive('feishu-token'),telegramSecret=derive('telegram');
  return (provider:'slack'|'feishu'|'telegram',owner:Principal,body:Uint8Array,header:(key:string)=>string)=>{
    // Fixed synthetic provider identities, never provisioned apps, tenants, chats or users.
    const decoded=provider==='slack'?
      slackIngress({signingSecret,scope:{tenant:owner.tenant,...ProtocolFixtureSources.slack},
        teamId:'TFIXTURE',appId:'AFIXTURE',botUser:'UBOTFIXTURE',findActor:id=>id==='UFIXTURE'?owner:undefined,
        acceptsChannel:id=>id==='CFIXTURE'})(body,header('x-slack-request-timestamp'),header('x-slack-signature')):
      provider==='telegram'?
        telegramIngress({webhookSecret:telegramSecret,botUsername:'RundoFixtureBot',
          scope:{tenant:owner.tenant,...ProtocolFixtureSources.telegram},
          findActor:id=>id==='712345'?owner:undefined,acceptsChat:(chat,topic)=>chat==='-1000712345'&&topic==='42'})(
          body,header('x-telegram-bot-api-secret-token')):
      feishuIngress({encryptKey,verificationToken,scope:{tenant:owner.tenant,...ProtocolFixtureSources.feishu},
        appId:'cli_fixture',tenantKey:'tenant_fixture',botOpenId:'ou_bot_fixture',
        findActor:id=>id==='ou_fixture'?owner:undefined,acceptsChat:id=>id==='oc_fixture'})(
        body,header('x-lark-request-timestamp'),header('x-lark-request-nonce'),header('x-lark-signature'));
    if(decoded.kind!=='accepted')return decoded;
    const result=api.receiveExternal(decoded.scope,decoded.actor,decoded.event,
      (actor,event)=>actor.actor===owner.actor&&actor.tenant===owner.tenant&&event.channel===provider);
    return result?{kind:'queued' as const,id:result.task.id,duplicate:result.duplicate}:({kind:'ignored'} as const);
  };
}
