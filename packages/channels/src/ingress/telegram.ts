import {timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {ExternalScope,Inbound,Principal} from '@rundo/protocol/ingress-contract';

const positive=z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const chatId=z.number().int().refine(value=>value!==0);
const Chat=z.object({id:chatId,type:z.enum(['private','group','supergroup','channel'])});
const Update=z.object({update_id:z.number().int().nonnegative(),message:z.unknown().optional()});
const Message=z.object({
  message_id:positive,chat:Chat,from:z.object({id:positive,is_bot:z.boolean()}).optional(),
  sender_chat:z.unknown().optional(),direct_messages_topic:z.unknown().optional(),
  message_thread_id:positive.optional(),text:z.string().max(12_100).optional(),
  entities:z.array(z.object({type:z.string().max(60),offset:z.number().int().nonnegative(),
    length:z.number().int().positive()})).max(256).optional(),
  reply_to_message:z.object({message_id:positive,chat:Chat,message_thread_id:positive.optional()}).optional(),
});

export function parseTelegramThread(value:string){
  const match=/^(-?[1-9][0-9]{0,15}):(0|[1-9][0-9]{0,15}):([1-9][0-9]{0,15})$/.exec(value);
  if(!match)return undefined;
  const [chat,topic,reply]=match.slice(1).map(Number);
  return [chat,topic,reply].every(Number.isSafeInteger)?{chat,topic,reply}:undefined;
}

type Config={
  webhookSecret:string;botUsername:string;scope:ExternalScope;
  findActor:(telegramUserId:string)=>Principal|undefined;acceptsChat:(chatId:string,topicId:string)=>boolean;
};
type Result=
  |{kind:'ignored'}|{kind:'unauthenticated'}|{kind:'invalid'}
  |{kind:'accepted';direct?:true;scope:ExternalScope;actor:Principal;event:Inbound};
export function telegramIngress(config:Config){
  const scope=ExternalScope.parse(config.scope);
  const bot=config.botUsername.toLowerCase();
  if(scope.channel!=='telegram'||!/^[A-Za-z0-9_-]{24,256}$/.test(config.webhookSecret)||
    !/^[a-z0-9_]{5,32}$/.test(bot))throw Error('Telegram 入站配置无效');
  const key=Buffer.from(config.webhookSecret);
  return (raw:Uint8Array,secretHeader:string):Result=>{
    // Telegram's per-installation secret authenticates the webhook, not the raw
    // body. A real endpoint would additionally require verified HTTPS transport.
    const header=Buffer.from(secretHeader);
    if(header.length!==key.length||!/^[A-Za-z0-9_-]{24,256}$/.test(secretHeader)||!timingSafeEqual(header,key))
      return {kind:'unauthenticated'};
    if(!raw.byteLength||raw.byteLength>65_536)return {kind:'invalid'};
    let json:unknown;
    try{json=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{return {kind:'invalid'};}
    const update=Update.safeParse(json);
    if(!update.success)return {kind:'invalid'};
    if(update.data.message===undefined)return {kind:'ignored'};
    const parsed=Message.safeParse(update.data.message);
    if(!parsed.success)return {kind:'invalid'};
    const msg=parsed.data,source=msg.from,topic=msg.message_thread_id??0;
    if(!source||source.is_bot||msg.sender_chat!==undefined||msg.direct_messages_topic!==undefined||
      msg.chat.type==='channel'||(msg.chat.type==='private'&&msg.chat.id!==source.id)||
      (topic!==0&&msg.chat.type==='group')||!msg.text)return {kind:'ignored'};
    const actor=Principal.safeParse(config.findActor(String(source.id)));
    if(!actor.success||actor.data.tenant!==scope.tenant||!config.acceptsChat(String(msg.chat.id),String(topic)))
      return {kind:'ignored'};
    const command=msg.entities?.find(entity=>entity.type==='bot_command'&&entity.offset===0);
    if(!command||command.length>40)return {kind:'ignored'};
    const prefix=msg.text.slice(0,command.length).toLowerCase(),rest=msg.text.slice(command.length);
    if((prefix!=='/rundo@'+bot&&(msg.chat.type!=='private'||prefix!=='/rundo'))||!/^\s+\S/.test(rest))
      return {kind:'ignored'};
    const parent=msg.reply_to_message;
    if(parent&&(parent.chat.id!==msg.chat.id||parent.chat.type!==msg.chat.type||(parent.message_thread_id??0)!==topic))
      return {kind:'ignored'};
    const event=Inbound.safeParse({channel:'telegram',installation:scope.installation,
      thread:[msg.chat.id,topic,parent?.message_id??msg.message_id].join(':'),
      messageId:String(update.data.update_id),text:rest.trim()});
    return event.success?{kind:'accepted',scope,actor:actor.data,event:event.data,...(msg.chat.type==='private'?{direct:true as const}:{})}:{kind:'invalid'};
  };
}
