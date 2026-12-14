import {createDecipheriv,createHash,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {ExternalScope,Inbound,Principal} from '@rundo/protocol/ingress-contract';

const Identifier=z.string().regex(/^[A-Za-z0-9_-]{2,100}$/);
const OptionalId=z.union([Identifier,z.literal('')]).transform(id=>id||undefined).optional();
const Outer=z.strictObject({encrypt:z.string().min(44).max(65_536)});
const Verify=z.strictObject({type:z.literal('url_verification'),token:z.string().max(256),challenge:z.string().min(1).max(256)});
const Callback=z.object({schema:z.literal('2.0'),header:z.object({
  event_id:Identifier,event_type:z.string().max(128),app_id:Identifier,tenant_key:Identifier,token:z.string().max(256),
}),event:z.unknown()});
const Message=z.object({
  sender:z.object({sender_type:z.string(),sender_id:z.object({open_id:Identifier})}),
  message:z.object({
    message_id:Identifier,chat_id:Identifier,chat_type:z.enum(['group','p2p']),
    root_id:OptionalId,parent_id:OptionalId,message_type:z.string(),content:z.string().max(16_384),
    mentions:z.array(z.object({key:z.string().regex(/^@_user_[0-9]{1,5}$/),id:z.object({open_id:Identifier})})).max(50).optional(),
  }),
});
const CardAction=z.object({operator:z.object({open_id:Identifier,tenant_key:Identifier.optional()}),
  context:z.object({open_chat_id:Identifier,open_message_id:z.string().regex(/^om_[A-Za-z0-9_-]{2,96}$/)}),
  action:z.object({tag:z.literal('button'),value:z.strictObject({rundo_decision:z.enum(['approve','reject']),
    rundo_value:z.string().max(110)})}),
});
const Text=z.strictObject({text:z.string().max(12_100)});

export type FeishuIngressConfig={
  encryptKey:string;verificationToken:string;scope:ExternalScope;appId:string;tenantKey:string;botOpenId:string;
  allowAssociationRoot?:boolean;allowCardActions?:boolean;allowThreadFollowup?:boolean;allowNativeFollowup?:boolean;
  findActor:(openId:string)=>Principal|undefined;acceptsChat:(chatId:string)=>boolean;
};
export type FeishuIngress=
  | {kind:'challenge';challenge:string}
  | {kind:'unauthenticated'}
  | {kind:'invalid'}
  | {kind:'ignored'}
  | {kind:'approval';actor:Principal;chatId:string;messageId:string;decision:'approve'|'reject';value:string}
  | {kind:'accepted';direct?:true;associationRoot?:true;replyMessageId?:string;replyParentId?:string;scope:ExternalScope;actor:Principal;event:Inbound};

const utf8=new TextDecoder('utf-8',{fatal:true});
function matches(value:string,expected:Buffer){
  const actual=Buffer.from(value);
  return actual.length===expected.length&&timingSafeEqual(actual,expected);
}

export function feishuIngress(config:FeishuIngressConfig,clock=Date.now){
  const scope=ExternalScope.parse(config.scope);
  if(scope.channel!=='feishu'||config.encryptKey.length<16||config.encryptKey.length>256||
    config.verificationToken.length<16||config.verificationToken.length>256)throw Error('飞书入站配置无效');
  const app=Identifier.parse(config.appId),tenant=Identifier.parse(config.tenantKey),bot=Identifier.parse(config.botOpenId);
  const key=createHash('sha256').update(config.encryptKey,'utf8').digest();
  const token=Buffer.from(config.verificationToken);
  const encryptKey=config.encryptKey;
  return (raw:Uint8Array,timestamp?:string,nonce?:string,signature?:string):FeishuIngress=>{
    if(raw.byteLength===0||raw.byteLength>65_536)return {kind:'invalid'};
    // The platform's encrypted URL setup probe is not an ordinary signed event.
    // Only a completely headerless, small, token-verified challenge can take this branch.
    const challengeOnly=timestamp===undefined&&nonce===undefined&&signature===undefined;
    if(challengeOnly){
      if(raw.byteLength>2048)return {kind:'unauthenticated'};
    }else{
      if(!timestamp||!nonce||!signature||!/^[1-9][0-9]{9,12}$/.test(timestamp)||Math.abs(clock()-Number(timestamp)*1000)>300_000||
        !/^[A-Za-z0-9_-]{1,128}$/.test(nonce)||!(/^[a-f0-9]{64}$/).test(signature))
        return {kind:'unauthenticated'};
      const expected=createHash('sha256').update(timestamp+nonce+encryptKey,'utf8').update(raw).digest();
      if(!timingSafeEqual(expected,Buffer.from(signature,'hex')))return {kind:'unauthenticated'};
    }
    const invalidFrame:FeishuIngress={kind:challengeOnly?'unauthenticated':'invalid'};
    let body:unknown;
    try{
      const {encrypt}=Outer.parse(JSON.parse(utf8.decode(raw)));
      const frame=Buffer.from(encrypt,'base64');
      if(frame.length<32||frame.length%16!==0||frame.toString('base64')!==encrypt)return invalidFrame;
      // The authenticated envelope carries the initial AES block followed by ciphertext.
      const cipher=createDecipheriv('aes-256-cbc',key,frame.subarray(0,16));
      body=JSON.parse(utf8.decode(Buffer.concat([cipher.update(frame.subarray(16)),cipher.final()])));
    }catch{return invalidFrame;}
    const verification=Verify.safeParse(body);
    if(verification.success)return matches(verification.data.token,token)?
      {kind:'challenge',challenge:verification.data.challenge}:{kind:'unauthenticated'};
    if(challengeOnly)return {kind:'unauthenticated'};
    const callback=Callback.safeParse(body);
    if(!callback.success)return {kind:'invalid'};
    const {header,event}=callback.data;
    if(header.app_id!==app||header.tenant_key!==tenant||!matches(header.token,token))return {kind:'unauthenticated'};
    if(config.allowCardActions&&header.event_type==='card.action.trigger'){
      const action=CardAction.safeParse(event);
      if(!action.success)return {kind:'invalid'};
      const {operator,context}=action.data;
      const actor=Principal.safeParse(config.findActor(operator.open_id));
      if(!actor.success||actor.data.tenant!==scope.tenant||
        (operator.tenant_key!==undefined&&operator.tenant_key!==tenant)||!config.acceptsChat(context.open_chat_id))
        return {kind:'unauthenticated'};
      const value=action.data.action.value;
      return {kind:'approval',actor:actor.data,chatId:context.open_chat_id,messageId:context.open_message_id,
        decision:value.rundo_decision,value:value.rundo_value};
    }
    if(header.event_type!=='im.message.receive_v1')return {kind:'ignored'};
    const payload=Message.safeParse(event);
    if(!payload.success)return {kind:'invalid'};
    const {sender,message}=payload.data;
    if(sender.sender_type!=='user'||message.message_type!=='text'||!config.acceptsChat(message.chat_id))
      return {kind:'ignored'};
    const actor=Principal.safeParse(config.findActor(sender.sender_id.open_id));
    if(!actor.success||actor.data.tenant!==scope.tenant)return {kind:'ignored'};
    let text:string;
    try{text=Text.parse(JSON.parse(message.content)).text;}catch{return {kind:'invalid'};}
    if(message.chat_type==='group'){
      const mention=message.mentions?.find(item=>item.id.open_id===bot);
      if(!mention||!text.startsWith(mention.key)||!/^[ \n\r\t]/.test(text.slice(mention.key.length)))return {kind:'ignored'};
      text=text.slice(mention.key.length).trim();
    }
    // A reply with no confirmed root is not a new thread.
    if(message.parent_id&&!message.root_id)return {kind:'invalid'};
    const normalized=Inbound.safeParse({channel:'feishu',installation:scope.installation,
      messageId:header.event_id,thread:message.chat_id+':'+(message.root_id??message.message_id),text});
    return normalized.success?{kind:'accepted',scope,actor:actor.data,event:normalized.data,...(message.chat_type==='p2p'?{direct:true as const}:{}),
      ...(config.allowAssociationRoot&&!message.root_id&&!message.parent_id?{associationRoot:true}:{}),
      ...(config.allowThreadFollowup&&message.root_id&&message.root_id!==message.message_id&&message.parent_id!==message.message_id?
        {replyMessageId:message.message_id,...(config.allowNativeFollowup&&message.parent_id&&message.parent_id!==message.root_id?
          {replyParentId:message.parent_id}:{})}:{})}:{kind:'invalid'};
  };
}
