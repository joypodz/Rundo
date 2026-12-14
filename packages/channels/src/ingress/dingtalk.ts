import {z} from 'zod';
import {Inbound} from '@rundo/protocol';

export const dingTalkTopic='/v1.0/im/bot/messages/get';
const id=z.string().regex(/^[\x21-\x7e]{1,128}$/);
export const dingTalkChat=z.string().regex(/^cid[A-Za-z0-9_+/=-]{2,116}$/);
type Registration=Readonly<{clientId:string;corpId:string;staffId:string;direct:boolean;groups:readonly string[]}>;
const frame=z.object({type:z.enum(['SYSTEM','CALLBACK']),headers:z.object({topic:id,messageId:id.optional()}),
  data:z.string().max(65536)});
const message=z.object({
  chatbotCorpId:id,senderCorpId:id,senderStaffId:id,robotCode:id,conversationId:dingTalkChat,conversationType:z.enum(['1','2']),
  msgId:id,msgtype:z.literal('text'),text:z.object({content:z.string().max(12000)}),isInAtList:z.boolean().optional(),
  chatbotUserId:id.optional(),senderId:id.optional(),
  // The addressed OpenAPI send targets a conversation. Never flatten a
  // more specific sub-thread into a room-wide broadcast.
  threadId:z.never().optional(),topicId:z.never().optional(),rootMessageId:z.never().optional(),
});
const json=(s:string):unknown=>{try{return JSON.parse(s);}catch{return undefined;}};
export function dingTalkTarget(config:Registration,thread:string){
  const [kind,chat,...more]=thread.split(':');
  if(more.length||!dingTalkChat.safeParse(chat).success||!chat)return;
  if(kind==='dm'&&config.direct)return {userIds:[config.staffId]};
  if(kind==='group'&&config.groups.includes(chat))return {openConversationId:chat};
}

/** Called only by the authenticated outbound Stream transport. No public
 * webhook ingests this unsigned JSON. Discard sender names, quoted data and
 * sessionWebhook URLs before the durable boundary. */
export function dingTalkFrame(config:Registration,installation:string,raw:string){
  if(Buffer.byteLength(raw)>65536)return;
  const parsed=frame.safeParse(json(raw));
  if(!parsed.success)return;
  const {type,headers:{topic,messageId},data}=parsed.data;
  if(type==='SYSTEM'&&topic==='disconnect')return {kind:'disconnect'} as const;
  if(!messageId)return;
  const ack=(code:200|500=200,value:object={response:null})=>JSON.stringify({
    code,headers:{contentType:'application/json',messageId},message:code===200?'OK':'internal error',data:JSON.stringify(value),
  });
  if(type==='SYSTEM'&&topic==='ping'){
    const ping=z.object({opaque:z.string().max(1024)}).safeParse(json(data));
    return ping.success?{kind:'ping' as const,reply:ack(200,ping.data)}:undefined;
  }
  if(type!=='CALLBACK'||topic!==dingTalkTopic)return;
  const ignored={kind:'ignored' as const,reply:ack()};
  const content=message.safeParse(json(data));
  if(!content.success)return ignored;
  const m=content.data,direct=m.conversationType==='1';
  if(m.robotCode!==config.clientId||m.chatbotCorpId!==config.corpId||m.senderCorpId!==config.corpId||
    m.senderStaffId!==config.staffId||m.senderId&&m.senderId===m.chatbotUserId||!direct&&!m.isInAtList)return ignored;
  const thread=(direct?'dm:':'group:')+m.conversationId;
  if(!dingTalkTarget(config,thread))return ignored;
  const text=m.text.content.trim();
  if(!text||!text.isWellFormed()||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)||Buffer.byteLength(text)>12000)return ignored;
  const event=Inbound.safeParse({channel:'dingtalk',installation,thread,messageId:m.msgId,text});
  return event.success?{kind:'accepted' as const,event:event.data,ack}:ignored;
}

export function dingTalkText(config:Registration,thread:string,content:string){
  const target=dingTalkTarget(config,thread);
  if(!target||!content.trim()||!content.isWellFormed()||Buffer.byteLength(content)>3000)throw Error('钉钉回执目标或正文无效');
  return {path:'userIds' in target?'/robot/oToMessages/batchSend':'/robot/groupMessages/send',
    body:{robotCode:config.clientId,...target,msgKey:'sampleText',msgParam:JSON.stringify({content})}};
}
