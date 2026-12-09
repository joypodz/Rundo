import {createHmac,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import type {Principal} from '@rundo/protocol';
import type {Task} from '@rundo/db';
import type {StatusDeliveryPort} from '@rundo/db/runtime-status-delivery';
import type {RuntimeChannelRegistration} from './channel-intake.ts';

type Registration=NonNullable<RuntimeChannelRegistration['telegram']>;
type Decision='approve'|'reject';
const positive=z.number().int().positive();
const chat=z.object({id:z.number().int(),type:z.enum(['private','group','supergroup'])});
const update=z.object({callback_query:z.object({
  id:z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),from:z.object({id:positive,is_bot:z.literal(false)}),data:z.string().max(64),
  message:z.object({message_id:positive,date:positive,chat,message_thread_id:positive.optional(),
    from:z.object({is_bot:z.literal(true),username:z.string()}),
    reply_to_message:z.object({message_id:positive,chat,message_thread_id:positive.optional()}),
  }),
})});
const uuid=z.uuid();
const pattern=/^r1([an])([A-Za-z0-9_-]{22})([A-Za-z0-9_-]{22})$/;
type Ledger={
  get(who:Principal,id:string):Task|undefined|Promise<Task|undefined>;
  decideApproval(who:Principal,id:string,choice:{approvalId:string;actionDigest:string;decision:Decision}):unknown|Promise<unknown>;
};

function mac(config:Registration,task:Task,decision:Decision){
  if(!task.approval)throw Error('缺少审批');
  return createHmac('sha256',config.webhookSecret).update(JSON.stringify(['rundo-telegram-approval-v1',config.installation,
    config.user,config.bot.toLowerCase(),config.chat,config.topic,task.tenant,task.actor,task.installation,task.thread,task.id,
    task.approval.id,task.approval.actionDigest,task.approval.expiresAt,decision])).digest().subarray(0,16);
}

export function telegramApprovalButtons(config:Registration|undefined,task:Task){
  if(!config?.directApproval||task.channel!=='telegram'||!uuid.safeParse(task.id).success||!task.approval)return undefined;
  // Telegram limits callback_data to 64 bytes: encode the UUID and a domain-separated 128-bit tag.
  const compact=Buffer.from(task.id.replace(/-/g,''),'hex').toString('base64url');
  const encode=(decision:Decision)=>'r1'+(decision==='approve'?'a':'n')+compact+mac(config,task,decision).toString('base64url');
  return {approve:encode('approve'),reject:encode('reject')};
}

/** Caller has already authenticated the per-installation webhook secret over TLS. */
export async function telegramApproval(config:Registration,installation:string,owner:Principal,ledger:Ledger,
  store:StatusDeliveryPort,raw:Uint8Array){
  let json:unknown;
  try{json=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(raw));}catch{return;}
  if(!json||typeof json!=='object'||!('callback_query' in json))return;
  const parsed=update.safeParse(json);
  if(!parsed.success)return {status:400 as const};
  const {from,message,data,id}=parsed.data.callback_query,reply=message.reply_to_message;
  const topic=message.message_thread_id??0;
  if(String(from.id)!==config.user||message.from.username.toLowerCase()!==config.bot.toLowerCase()||
    String(message.chat.id)!==config.chat||String(topic)!==config.topic||
    (message.chat.type==='private'&&message.chat.id!==from.id)||
    reply.chat.id!==message.chat.id||reply.chat.type!==message.chat.type||(reply.message_thread_id??0)!==topic||
    message.message_id===reply.message_id)return {status:403 as const};
  const [,action,encodedId,encodedTag]=pattern.exec(data)??[];
  if(!action||!encodedId||!encodedTag)return {status:400 as const};
  const bytes=Buffer.from(encodedId,'base64url'),tag=Buffer.from(encodedTag,'base64url');
  if(bytes.length!==16||tag.length!==16||bytes.toString('base64url')!==encodedId||tag.toString('base64url')!==encodedTag)
    return {status:400 as const};
  const rawId=bytes.toString('hex');
  const key=[rawId.slice(0,8),rawId.slice(8,12),rawId.slice(12,16),rawId.slice(16,20),rawId.slice(20)].join('-');
  const task=await ledger.get(owner,key),decision=action==='a'?'approve':'reject';
  let accepted=false;
  if(task?.approval&&task.channel==='telegram'&&task.installation===installation&&
    task.thread===[message.chat.id,topic,reply.message_id].join(':')&&timingSafeEqual(mac(config,task,decision),tag)&&
    await store.matchesApprovalCard(owner,task.id,String(message.message_id))){
    try{accepted=Boolean(await ledger.decideApproval(owner,key,{approvalId:task.approval.id,
      actionDigest:task.approval.actionDigest,decision}));}catch{/* Stale or already decided differently. */}
  }
  // Telegram supports returning a Bot API acknowledgement directly in the webhook response.
  return {status:200 as const,answer:{method:'answerCallbackQuery',callback_query_id:id,cache_time:0,
    text:accepted?(decision==='approve'?'已批准执行':'已拒绝执行'):'审批未确认，请打开工作台核对。'}};
}
