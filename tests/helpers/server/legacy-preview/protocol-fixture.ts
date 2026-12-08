import {createHmac} from 'node:crypto';
import {mockGitHubIngress} from '../../../../apps/server/test-dependencies.ts';
import {slackIngress} from '../../../../apps/server/test-dependencies.ts';
import {telegramIngress} from '../../../../apps/server/test-dependencies.ts';
import {feishuIngress} from '../../../../apps/server/test-dependencies.ts';
import {ProtocolFixtureSources,type ExternalScope,type Inbound,type Principal} from '../../../../apps/server/test-dependencies.ts';


type Admission={task:{id:string};duplicate:boolean}|
  {fragment:{groupId:string;dueAt:number;taskId:string|null;duplicate:boolean}}|undefined;
type Admitted={task:{id:string};duplicate:boolean}|undefined;
type GithubAdmit=(scope:ExternalScope,who:Principal,event:Inbound,delivery:string)=>Admitted|Promise<Admitted>;
type Stopped={taskId:string;state:string;duplicate:boolean}|undefined;
type GithubStop=(scope:ExternalScope,who:Principal,event:Inbound,delivery:string,id:string)=>Stopped|Promise<Stopped>;
type Stop=(who:Principal,event:Inbound,id:string)=>Stopped|Promise<Stopped>;
export function makeProtocolFixture(admit:(scope:ExternalScope,who:Principal,event:Inbound)=>Admission|Promise<Admission>,
  secret:string,stop?:Stop,admitGithub?:GithubAdmit,stopGithub?:GithubStop){
  if(!/^[0-9a-f]{64}$/.test(secret))throw Error('RUNDO_MOCK_CHANNEL_SECRET 必须是 64 位小写十六进制');
  const key=Buffer.from(secret,'hex');
  const derive=(name:string)=>createHmac('sha256',key).update('rundo/fixture/'+name+'/v1').digest('hex');
  const signingSecret=derive('slack'),encryptKey=derive('feishu'),verificationToken=derive('feishu-token'),telegramSecret=derive('telegram');
  const githubSecret=derive('github');
  const receive=async(provider:keyof typeof ProtocolFixtureSources,owner:Principal,body:Uint8Array,header:(key:string)=>string)=>{
    if(provider==='github'){
      if(!admitGithub)return {kind:'ignored'} as const;
      const decoded=mockGitHubIngress(owner,{tenant:owner.tenant,...ProtocolFixtureSources.github},githubSecret)(
        body,header('x-github-event'),header('x-github-delivery'),header('x-hub-signature-256'));
      if(decoded.kind!=='accepted')return decoded;
      if(decoded.stopTaskId){
        if(!stopGithub)return {kind:'control-unavailable'} as const;
        const stopped=await stopGithub(decoded.scope,decoded.actor,decoded.event,decoded.delivery,decoded.stopTaskId);
        return stopped?{kind:'controlled' as const,...stopped}:{kind:'control-missing' as const};
      }
      const result=await admitGithub(decoded.scope,decoded.actor,decoded.event,decoded.delivery);
      return result?{kind:'queued' as const,id:result.task.id,duplicate:result.duplicate}:{kind:'ignored'} as const;
    }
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
    if(decoded.actor.actor!==owner.actor||decoded.actor.tenant!==owner.tenant||decoded.scope.tenant!==owner.tenant||
      decoded.event.channel!==provider||decoded.scope.installation!==decoded.event.installation)
      return {kind:'ignored'} as const;
    const text=decoded.event.text.trim();
    if(/^\/stop(?:\s|$)/i.test(text)){
      const command=/^\/stop\s+([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.exec(text);
      if(!command)return {kind:'invalid'} as const;
      if(!stop)return {kind:'control-unavailable'} as const;
      const stopped=await stop(owner,decoded.event,command[1].toLowerCase());
      return stopped?{kind:'controlled' as const,...stopped}:{kind:'control-missing' as const};
    }
    const result=await admit(decoded.scope,owner,decoded.event);
    if(!result)return {kind:'ignored'} as const;
    if('fragment' in result)return {kind:'buffered' as const,...result.fragment};
    return {kind:'queued' as const,id:result.task.id,duplicate:result.duplicate};
  };
  return Object.assign(receive,{githubEnabled:Boolean(admitGithub)});
}
