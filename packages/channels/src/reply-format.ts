import {createHash} from 'node:crypto';
import {TerminalRunState} from '@rundo/protocol/execution';
import {parseTelegramThread} from './telegram-ingress.ts';
import type {DeliveryClaim} from './index.ts';

const labels={succeeded:'已完成',failed:'未完成',cancelled:'已取消'} as const;
const identifier=/^[A-Za-z0-9:_-]{1,128}$/;
type Intent=Pick<DeliveryClaim,'id'|'taskId'|'tenant'|'channel'|'installation'|'thread'|'taskState'>;
export function formatStatusReply(intent:Intent){
  if(!identifier.test(intent.taskId)||!/^[A-Za-z0-9:_-]{1,256}$/.test(intent.id))throw Error('回执标识无效');
  const state=TerminalRunState.parse(intent.taskState);
  const text='Rundo 任务 '+intent.taskId+'：'+labels[state]+'。';
  if(intent.channel==='slack'){
    const match=/^([A-Za-z0-9]{2,48}):([1-9][0-9]{9,12}\.[0-9]{6})$/.exec(intent.thread);
    if(!match)throw Error('Slack 原线程无效');
    // No claim that Slack will deduplicate network retries.
    return {provider:'slack',path:'/api/chat.postMessage',body:{channel:match[1],thread_ts:match[2],text,
      mrkdwn:false,unfurl_links:false,unfurl_media:false},deduplicationWindowMs:0} as const;
  }
  if(intent.channel==='feishu'){
    const match=/^[A-Za-z0-9_-]{2,100}:(om_[A-Za-z0-9_-]{2,96})$/.exec(intent.thread);
    if(!match)throw Error('飞书原线程无效');
    const id=createHash('sha256').update(JSON.stringify([intent.tenant,intent.installation,intent.id,intent.thread,text])).digest();
    id[6]=(id[6]&0x0f)|0x40;id[8]=(id[8]&0x3f)|0x80;
    const raw=id.subarray(0,16).toString('hex');
    const uuid=[raw.slice(0,8),raw.slice(8,12),raw.slice(12,16),raw.slice(16,20),raw.slice(20)].join('-');
    return {provider:'feishu',path:'/open-apis/im/v1/messages/'+match[1]+'/reply',
      body:{msg_type:'text',reply_in_thread:true,content:JSON.stringify({text}),uuid},deduplicationWindowMs:3_600_000} as const;
  }
  if(intent.channel==='telegram'){
    const target=parseTelegramThread(intent.thread);
    if(!target)throw Error('Telegram 原话题或回复目标无效');
    return {provider:'telegram',method:'sendMessage',body:{chat_id:target.chat,text,
      ...(target.topic?{message_thread_id:target.topic}:{}),
      reply_parameters:{message_id:target.reply,allow_sending_without_reply:false}},
      deduplicationWindowMs:0} as const;
  }
  throw Error('该渠道没有状态回执格式');
}

/** Decorates the same bound receipt, never changing the destination or delivery identity. */
export function formatStatusCard(intent:Intent,workspaceUrl?:string){
  const reply=formatStatusReply(intent);
  if(!workspaceUrl)return reply;
  // Caller validates an administrator-chosen workspace address. It must carry no approval or access grant.
  const button='打开 Rundo 工作台';
  const text='Rundo 任务 '+intent.taskId+'：'+labels[intent.taskState]+'。';
  if(reply.provider==='slack')return {...reply,body:{...reply.body,blocks:[
    {type:'section',text:{type:'plain_text',text}},
    {type:'actions',elements:[{type:'button',text:{type:'plain_text',text:button},
      action_id:'rundo_open_workspace',url:workspaceUrl}]},
  ]}};
  if(reply.provider==='feishu')return {...reply,body:{...reply.body,msg_type:'interactive',content:JSON.stringify({
    schema:'2.0',header:{title:{tag:'plain_text',content:text}},
    body:{elements:[{tag:'button',text:{tag:'plain_text',content:button},type:'default',
      behaviors:[{type:'open_url',default_url:workspaceUrl}]}]},
  })}};
  return {...reply,body:{...reply.body,reply_markup:{inline_keyboard:[[{text:button,url:workspaceUrl}]]}}};
}
