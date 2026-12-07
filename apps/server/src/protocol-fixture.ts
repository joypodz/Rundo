import {createHmac} from 'node:crypto';
import {slackIngress} from '@rundo/channels/slack-ingress';
import {feishuIngress} from '@rundo/channels/feishu-ingress';
import type {Principal} from '@rundo/protocol';
import type {ControlPlane} from './control-plane.ts';

export function makeProtocolFixture(api:ControlPlane,secret:string){
  const key=Buffer.from(secret,'hex');
  const derive=(name:string)=>createHmac('sha256',key).update('rundo/fixture/'+name+'/v1').digest('hex');
  const signingSecret=derive('slack'),encryptKey=derive('feishu'),verificationToken=derive('feishu-token');
  return (provider:'slack'|'feishu',owner:Principal,body:Uint8Array,header:(key:string)=>string)=>{
    // Fixed synthetic provider identities, never provisioned apps, tenants, chats or users.
    const decoded=provider==='slack'?
      slackIngress({signingSecret,scope:{tenant:owner.tenant,channel:'slack',installation:'slack-fixture'},
        teamId:'TFIXTURE',appId:'AFIXTURE',botUser:'UBOTFIXTURE',findActor:id=>id==='UFIXTURE'?owner:undefined,
        acceptsChannel:id=>id==='CFIXTURE'})(body,header('x-slack-request-timestamp'),header('x-slack-signature')):
      feishuIngress({encryptKey,verificationToken,scope:{tenant:owner.tenant,channel:'feishu',installation:'feishu-fixture'},
        appId:'cli_fixture',tenantKey:'tenant_fixture',botOpenId:'ou_bot_fixture',
        findActor:id=>id==='ou_fixture'?owner:undefined,acceptsChat:id=>id==='oc_fixture'})(
        body,header('x-lark-request-timestamp'),header('x-lark-request-nonce'),header('x-lark-signature'));
    if(decoded.kind!=='accepted')return decoded;
    const result=api.receiveExternal(decoded.scope,decoded.actor,decoded.event,
      (actor,event)=>actor.actor===owner.actor&&actor.tenant===owner.tenant&&event.channel===provider);
    return result?{kind:'queued' as const,id:result.task.id,duplicate:result.duplicate}:({kind:'ignored'} as const);
  };
}
