import {createHash} from 'node:crypto';
import {TerminalRunState} from '@rundo/protocol/execution';
import {parseTelegramThread} from '../ingress/telegram.ts';
import type {DeliveryClaim} from '../index.ts';

const labels={succeeded:'已完成',failed:'未完成',cancelled:'已取消'} as const;
const identifier=/^[A-Za-z0-9:_-]{1,128}$/;
type Intent=Pick<DeliveryClaim,'id'|'taskId'|'tenant'|'channel'|'installation'|'thread'|'taskState'>;
type ThreadIntent=Omit<Intent,'taskState'>;
const statusText=(taskId:string,state:unknown)=>'Rundo 任务 '+taskId+'：'+labels[TerminalRunState.parse(state)]+'。';

function formatThreadReply(intent:ThreadIntent,text:string){
  if(!identifier.test(intent.taskId)||!/^[A-Za-z0-9:_-]{1,256}$/.test(intent.id))throw Error('回执标识无效');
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
    // The digest is always 32 bytes; readUInt8 also checks the offsets at runtime.
    id[6]=(id.readUInt8(6)&0x0f)|0x40;id[8]=(id.readUInt8(8)&0x3f)|0x80;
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

/** The caller has checked the private route and the complete terminal receipt.
 * Render as plain text, preserving the original provider-specific reply target. */
export function formatPrivateAnswer(intent:Intent,text:string){
  if(!['telegram','feishu'].includes(intent.channel)||intent.taskState!=='succeeded'||!text.trim()||
    Buffer.byteLength(text)>1800||!text.isWellFormed())throw Error('原会话回复无效');
  const reply=formatThreadReply(intent,text);
  // Never let output trigger a Telegram URL preview.
  return reply.provider==='telegram'?{...reply,body:{...reply.body,link_preview_options:{is_disabled:true}}}:reply;
}

export const formatStatusReply=(intent:Intent)=>formatThreadReply(intent,statusText(intent.taskId,intent.taskState));

/** Decorates the same bound receipt, never changing the destination or delivery identity. */
export function formatStatusCard(intent:Intent,workspaceUrl?:string){
  const reply=formatStatusReply(intent);
  return workspaceUrl?card(reply,statusText(intent.taskId,intent.taskState),workspaceUrl):reply;
}

export function formatIntakeReceipt(intent:ThreadIntent,localUnavailable:boolean,workspaceUrl?:string){
  const text='Rundo 任务 '+intent.taskId+'：已接单，需审批才会执行。'+(localUnavailable?
    '接单时所选本机执行器不可用。请在 Rundo 工作台检查 Agent 接入。':'请在 Rundo 工作台查看审批。');
  const reply=formatThreadReply(intent,text);
  return workspaceUrl?card(reply,text,workspaceUrl):reply;
}

export function formatRollbackReviewCard(intent:ThreadIntent,workspaceUrl:string){
  if(intent.channel!=='feishu')throw Error('该渠道不支持回滚入口');
  const text='Rundo 任务 '+intent.taskId+'：请在工作台核对回滚预览。此卡片不会修改文件。';
  return card(formatThreadReply(intent,text),text,workspaceUrl);
}

export function formatApprovalReviewCard(intent:ThreadIntent,workspaceUrl:string,decision?:{approve:string;reject:string}){
  const text='Rundo 任务 '+intent.taskId+'：请打开工作台查看审批状态。';
  const reply=formatThreadReply(intent,text);
  if(decision&&reply.provider==='slack'){
    const action=(choice:'approve'|'reject',label:string)=>({type:'button',action_id:'rundo_'+choice+'_start',
      text:{type:'plain_text',text:label},value:decision[choice],
      confirm:{title:{type:'plain_text',text:'确认任务决定'},text:{type:'plain_text',
        text:'请先在 Rundo 工作台核对当前审批内容。此操作只提交这一项任务的审批决定。'},
        confirm:{type:'plain_text',text:label},deny:{type:'plain_text',text:'返回'}}});
    return {...reply,body:{...reply.body,blocks:[
      {type:'section',text:{type:'plain_text',text}},
      {type:'actions',block_id:'rundo_start_review_v1',elements:[{type:'button',action_id:'rundo_open_workspace',
        text:{type:'plain_text',text:'打开 Rundo 工作台'},url:workspaceUrl},
        action('approve','批准执行'),action('reject','拒绝执行')]},
    ]}};
  }
  if(decision&&reply.provider==='feishu'){
    const link={tag:'button',text:{tag:'plain_text',content:'打开 Rundo 工作台'},type:'default',
      behaviors:[{type:'open_url',default_url:workspaceUrl}]};
    const action=(choice:'approve'|'reject',label:string)=>({tag:'button',type:'default',
      text:{tag:'plain_text',content:label},
      behaviors:[{type:'callback',value:{rundo_decision:choice,rundo_value:decision[choice]}}]});
    return {...reply,body:{...reply.body,msg_type:'interactive',content:JSON.stringify({schema:'2.0',
      header:{title:{tag:'plain_text',content:text}},
      body:{elements:[link,action('approve','批准执行'),action('reject','拒绝执行')]}})}};
  }
  if(decision&&reply.provider==='telegram')return {...reply,body:{...reply.body,reply_markup:{inline_keyboard:[
    [{text:'打开 Rundo 工作台',url:workspaceUrl}],
    [{text:'批准执行',callback_data:decision.approve},{text:'拒绝执行',callback_data:decision.reject}],
  ]}}};
  return card(reply,text,workspaceUrl);
}

function card(reply:ReturnType<typeof formatThreadReply>,text:string,workspaceUrl:string){
  // Caller validates an administrator-chosen workspace address. It must carry no approval or access grant.
  const button='打开 Rundo 工作台';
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
