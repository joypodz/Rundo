import {createHmac,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {ExternalScope,Inbound,Principal} from '@rundo/protocol/ingress-contract';

const SlackId=z.string().regex(/^[A-Za-z0-9]{2,48}$/);
const SlackTs=z.string().regex(/^[1-9][0-9]{9,12}\.[0-9]{6}$/);
const Envelope=z.object({type:z.string().max(50)});
const Callback=z.object({
  type:z.literal('event_callback'),team_id:SlackId,api_app_id:SlackId,event_id:SlackId,
  event:z.object({type:z.string().max(50),subtype:z.string().optional(),bot_id:z.string().optional()}),
});
const Mention=z.object({type:z.literal('app_mention'),user:SlackId,channel:SlackId,ts:SlackTs,
  thread_ts:SlackTs.optional(),text:z.string().min(1).max(12_100)});
const Verification=z.object({type:z.literal('url_verification'),challenge:z.string().min(1).max(256)});

export type SlackIngressConfig={
  allowAssociationRoot?:boolean;signingSecret:string;scope:ExternalScope;teamId:string;appId:string;botUser:string;
  findActor:(slackUserId:string)=>Principal|undefined;
  acceptsChannel:(channelId:string)=>boolean;
};
export type SlackPrivateRuleRoot=Readonly<{installation:string;thread:string;messageId:string;rawText:string;instruction:string}>;

/** undefined: ordinary mention; null: reserved but malformed. Preserve the signed source text separately. */
export function slackRuleInstruction(rawText:string,bot:string):string|null|undefined{
  const head='<@'+bot+'>';
  if(!rawText.startsWith(head))return;
  const tail=rawText.slice(head.length);
  if(!/^[ \t\r\n]/.test(tail))return;
  const body=tail.trimStart();
  if(!/^\/review-rules(?:\s|$)/i.test(body))return;
  const instruction=/^\/review-rules[ \t]+([\s\S]+)$/.exec(body)?.[1]?.trim();
  return instruction&&Buffer.byteLength(rawText)<=12_100&&Buffer.byteLength(instruction)<=12_000?instruction:null;
}
export type SlackIngress=
  |{kind:'challenge';challenge:string}
  |{kind:'ignored'}
  |{kind:'unauthenticated'}
  |{kind:'invalid'}
  |{kind:'private-rule-root';actor:Principal;request:SlackPrivateRuleRoot}
  |{kind:'accepted';associationRoot?:true;scope:ExternalScope;actor:Principal;event:Inbound};

export function slackIngress(config:SlackIngressConfig,clock=Date.now){
  const scope=ExternalScope.parse(config.scope);
  if(scope.channel!=='slack'||config.signingSecret.length<16||config.signingSecret.length>256)
    throw Error('Slack 入站配置无效');
  const team=SlackId.parse(config.teamId),app=SlackId.parse(config.appId),bot=SlackId.parse(config.botUser);
  const prefix=new RegExp('^<@'+bot+'>[ \\t\\r\\n]+');
  const key=Buffer.from(config.signingSecret,'utf8');
  return (raw:Uint8Array,timestamp:string,signature:string):SlackIngress=>{
    if(raw.byteLength>65_536||raw.byteLength===0)return {kind:'invalid'};
    if(!/^[1-9][0-9]{9,12}$/.test(timestamp)||Math.abs(clock()-Number(timestamp)*1000)>300_000||
      !/^v0=[0-9a-f]{64}$/.test(signature))return {kind:'unauthenticated'};
    // Sign the exact bytes Slack supplied, never a re-serialized body or a decoded replacement string.
    const digest=createHmac('sha256',key).update('v0:'+timestamp+':').update(raw).digest();
    if(!timingSafeEqual(digest,Buffer.from(signature.slice(3),'hex')))return {kind:'unauthenticated'};
    let json:unknown;
    try{json=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{return {kind:'invalid'};}
    const shape=Envelope.safeParse(json);
    if(!shape.success)return {kind:'invalid'};
    if(shape.data.type==='url_verification'){
      const verification=Verification.safeParse(json);
      return verification.success?{kind:'challenge',challenge:verification.data.challenge}:{kind:'invalid'};
    }
    if(shape.data.type!=='event_callback')return {kind:'ignored'};
    const envelope=Callback.safeParse(json);
    if(!envelope.success)return {kind:'invalid'};
    const payload=envelope.data;
    if(payload.team_id!==team||payload.api_app_id!==app)return {kind:'unauthenticated'};
    if(payload.event.type!=='app_mention'||payload.event.subtype||payload.event.bot_id)return {kind:'ignored'};
    const source=Mention.safeParse((json as {event:unknown}).event);
    if(!source.success)return {kind:'invalid'};
    const {user,channel,ts,thread_ts,text}=source.data;
    const actor=Principal.safeParse(config.findActor(user));
    if(!actor.success||actor.data.tenant!==scope.tenant||!config.acceptsChannel(channel)||!prefix.test(text))
      return {kind:'ignored'};
    const instruction=slackRuleInstruction(text,bot);
    if(instruction!==undefined){
      // This explicit command must not fall through to ordinary intake or thread association,
      // including when no private workspace is enrolled or the mention is a thread reply.
      if(!instruction||thread_ts!==undefined)return {kind:'ignored'};
      return {kind:'private-rule-root',actor:actor.data,request:{installation:scope.installation,thread:channel+':'+ts,
        messageId:payload.event_id,rawText:text,instruction}};
    }
    const event=Inbound.safeParse({channel:'slack',installation:scope.installation,
      thread:channel+':'+(thread_ts??ts),messageId:payload.event_id,text:text.replace(prefix,'')});
    return event.success?{kind:'accepted',scope,actor:actor.data,event:event.data,...(config.allowAssociationRoot&&!thread_ts?{associationRoot:true}:{})}:{kind:'invalid'};
  };
}
