import {dingTalkSender} from './dingtalk.ts';
import {writeJson,post} from './channel-json.ts';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {formatPrivateAnswer,formatApprovalReviewCard,formatIntakeReceipt,formatStatusCard,formatRollbackReviewCard} from '@rundo/channels/reply-format';
import type {IntakeReceipt,LiveCardClaim} from '@rundo/db/runtime-intake-receipts';
import {confirmedFeishuReply} from '@rundo/channels/feishu-reply';
import {parseTelegramThread} from '@rundo/channels/telegram-ingress';
import type {Task} from '@rundo/db';
import type {RuntimeChannelRegistration} from './channel-intake.ts';
import {feishuApprovalButtons} from './feishu-approval.ts';
import {telegramApprovalButtons} from './telegram-approval.ts';
import {slackApprovalButtons} from './slack-approval.ts';
import {RuntimeStatusCardUrl} from './status-card-url.ts';
import {TerminalRunState} from '@rundo/protocol/execution';

const rejected=()=>Error('渠道状态发送未确认');
const slackTs=z.string().regex(/^[1-9][0-9]{9,12}\.[0-9]{6}$/);
const slackConfirm=z.object({ok:z.literal(true),channel:z.string(),ts:slackTs,message:z.object({thread_ts:slackTs})});
const telegramConfirm=z.object({ok:z.literal(true),result:z.object({message_id:z.number().int().positive(),
  message_thread_id:z.number().int().optional(),chat:z.object({id:z.number().int()}),reply_to_message:z.object({message_id:z.number().int()})})});

type Destination=Pick<Task,'id'|'tenant'|'channel'|'installation'|'thread'>;
/** A private answer is possible only through the explicit automatic reply policy.
 * Manual status delivery never accepts user or Worker text. */
export function channelStatusSender(config:RuntimeChannelRegistration){
  const ding=config.dingtalk&&dingTalkSender(config.dingtalk);
  function dingMessage(task:Destination,state:'intake'|'succeeded'|'cancelled'|'failed',answer?:string,unavailable=false){
    const label={intake:'已接单，请在 Rundo 核对并批准',succeeded:'已完成',cancelled:'已取消',failed:'未完成'}[state];
    const url=config.dingtalk?.statusCardUrl;
    return 'Rundo · '+task.id.slice(0,8)+' · '+label+(unavailable?'（本机 Agent 暂不可用）':'')+
      (answer?'\n'+answer:url?'\n'+url+'#rundo-task='+task.id:'');
  }
  const cardUrls={
    slack:RuntimeStatusCardUrl.optional().parse(config.slack?.statusCardUrl),
    feishu:RuntimeStatusCardUrl.optional().parse(config.feishu?.statusCardUrl),
    telegram:RuntimeStatusCardUrl.optional().parse(config.telegram?.statusCardUrl),
  };
  const tokens={slack:config.slack?.statusToken,feishu:config.feishu?.statusToken,telegram:config.telegram?.statusToken};
  const available=(channel:string)=>channel==='dingtalk'?!!ding:channel==='slack'||channel==='feishu'||channel==='telegram'?Boolean(tokens[channel]):false;
  if(!ding&&!Object.values(tokens).some(Boolean))return undefined;
  const reviewAvailable=(channel:string)=>available(channel)&&Boolean(cardUrls[channel as keyof typeof cardUrls]);
  const intakeAvailable=(channel:string)=>available(channel)&&config[channel as keyof RuntimeChannelRegistration]?.intakeReceipt===true;
  function stillBound(receipt:Pick<Task,'channel'|'installation'|'thread'>){
    if(receipt.channel==='dingtalk')return !!ding?.stillBound(receipt);
    if(receipt.channel==='slack')return receipt.thread.split(':')[0]===config.slack?.channel;
    if(receipt.channel==='feishu')return Boolean(config.feishu&&
      receipt.installation==='feishu-live-'+config.feishu.installation&&receipt.thread.split(':')[0]===config.feishu.chat);
    const target=receipt.channel==='telegram'?parseTelegramThread(receipt.thread):undefined;
    return Boolean(target&&config.telegram&&String(target.chat)===config.telegram.chat&&String(target.topic)===config.telegram.topic);
  }
  function scoped(task:Destination,suffix:'terminal'|'approval'|'rollback'){
    return {id:task.id+':'+suffix,taskId:task.id,tenant:task.tenant,
      channel:task.channel as 'slack'|'feishu'|'telegram',installation:task.installation,thread:task.thread};
  }
  // Do not send task instructions, approval IDs, digests, or authentication material.
  async function deliver(task:Pick<Task,'channel'|'installation'|'thread'>,intent:ReturnType<typeof formatPrivateAnswer>|ReturnType<typeof formatStatusCard>|ReturnType<typeof formatApprovalReviewCard>){
    const token=tokens[intent.provider];
    // The persisted source may predate a local channel rebind. Check the current
    // destination before any network write, even if the installation ID stayed the same.
    if(!token||intent.provider!==task.channel||!stillBound(task))throw rejected();
    if(intent.provider==='slack'){
      const result=slackConfirm.safeParse(await post('https://slack.com'+intent.path,{authorization:'Bearer '+token},intent.body));
      if(!result.success||result.data.channel!==intent.body.channel||result.data.message.thread_ts!==intent.body.thread_ts||
        result.data.ts===intent.body.thread_ts)throw rejected();
      return result.data.ts;
    }else if(intent.provider==='feishu'){
      // Keep the official SDK outside the standalone CLI and unrelated channel startup paths.
      if(!config.feishu)throw rejected();
      const {sendFeishuSdkReply}=await import('./feishu-sdk.ts');
      const result=await sendFeishuSdkReply(config.feishu.app,token,intent.path,intent.body,post);
      const receipt=confirmedFeishuReply(task.thread,result);
      if(!receipt)throw rejected();
      return receipt;
    }else{
      const target=parseTelegramThread(task.thread);
      if(!target)throw rejected();
      const result=telegramConfirm.safeParse(await post('https://api.telegram.org/bot'+token+'/'+intent.method,{},intent.body));
      if(!result.success||result.data.result.chat.id!==target.chat||(result.data.result.message_thread_id??0)!==target.topic||
        result.data.result.reply_to_message.message_id!==target.reply||result.data.result.message_id===target.reply)throw rejected();
      return String(result.data.result.message_id);
    }
  }
  const rollbackAvailable=()=>config.feishu?.threadRollback===true&&reviewAvailable('feishu');
  const f=config.feishu;
  const liveBinding=f?.liveStatusCard&&f.intakeReceipt&&cardUrls.feishu&&tokens.feishu?
    createHash('sha256').update(JSON.stringify(['feishu-live-card-v1',f.installation,f.app,f.tenant,f.user,f.bot,f.chat,cardUrls.feishu])).digest('hex'):undefined;
  function resultLink(id:string){
    if(!liveBinding||!cardUrls.feishu||!z.uuid().safeParse(id).success)throw rejected();
    const link=new URL(cardUrls.feishu);
    link.hash='rundo-result='+id; // Selector only. The destination still requires an independent owner credential.
    return link.href;
  }
  return Object.freeze({available,reviewAvailable,intakeAvailable,rollbackAvailable,stillBound,liveBinding,
    resultOrigin:()=>liveBinding?new URL(cardUrls.feishu!).origin:undefined,
    async patchLiveCard(card:LiveCardClaim){
      const root=card.thread.split(':')[1];
      if(!liveBinding||!f||!tokens.feishu||card.binding!==liveBinding||card.child===root||
        !stillBound({...card,channel:'feishu'}))throw rejected();
      const labels={submitting:'正在启动',running:'执行中',cancel_requested:'正在取消',succeeded:'已完成',failed:'未完成',cancelled:'已取消'} as const;
      if(!Object.hasOwn(labels,card.target))throw rejected();
      // Deliberately compose from the task id and public state only: never forward output, tool arguments or thoughts.
      const ready=card.longResult===true&&['succeeded','failed','cancelled'].includes(card.target);
      const content=JSON.stringify({schema:'2.0',header:{title:{tag:'plain_text',content:'Rundo 任务 '+card.id+'：'+labels[card.target]+'。'}},
        body:{elements:[{tag:'button',text:{tag:'plain_text',content:ready?'登录工作台下载已保留输出（TXT）':'打开 Rundo 工作台'},type:'default',
          behaviors:[{type:'open_url',default_url:ready?resultLink(card.id):cardUrls.feishu}]}]}});
      const {patchFeishuSdkCard}=await import('./feishu-sdk.ts');
      return patchFeishuSdkCard(f.app,tokens.feishu,card.child,content,(url,headers,data)=>writeJson('PATCH',url,headers,data));
    },
    rollbackOrigin:()=>rollbackAvailable()?new URL(cardUrls.feishu!).origin:undefined,
    async sendRollbackReview(task:Task){
      if(task.channel!=='feishu'||!rollbackAvailable()||task.thread.split(':')[0]!==config.feishu?.chat)throw rejected();
      const url=new URL(cardUrls.feishu!);
      // A task selector, not a token or approval. The workbench authenticates before looking it up.
      url.hash='rundo-task='+task.id;
      await deliver(task,formatRollbackReviewCard(scoped(task,'rollback'),url.href));
    },
    sendIntake(receipt:IntakeReceipt,allowed?:()=>Promise<boolean>){
      // Reusing an installation ID after rebinding must not disclose a receipt in the former chat.
      if(!intakeAvailable(receipt.channel)||!stillBound(receipt))throw rejected();
      if(receipt.channel==='dingtalk'){
        if(!ding)throw rejected();
        return ding.send(receipt,dingMessage(receipt,'intake',undefined,receipt.availability==='local_unavailable'),allowed);
      }
      return deliver(receipt,formatIntakeReceipt({...receipt,channel:receipt.channel,id:receipt.id+':intake',taskId:receipt.id},
        receipt.availability==='local_unavailable',cardUrls[receipt.channel]));
    },
    async answerQuestion(installation:string,thread:string,text:string,allowed:()=>Promise<boolean>){
      if(!ding||!await allowed())throw rejected();
      return ding.send({thread,installation},text,allowed);
    },
    async sendOrigin(task:Destination&Pick<Task,'state'>,answer:string|undefined,allowed:()=>Promise<boolean>){
      const state=TerminalRunState.parse(task.state);
      if(!stillBound(task)||!await allowed())throw rejected();
      if(task.channel==='dingtalk'){
        if(!ding||answer&&!task.thread.startsWith('dm:'))throw rejected();
        return ding.send(task,dingMessage(task,state,answer),allowed);
      }
      const intent={...scoped(task,'terminal'),taskState:state};
      const link=cardUrls[intent.channel];
      return deliver(task,answer?formatPrivateAnswer(intent,answer):
        formatStatusCard(intent,link?link+'#rundo-task='+task.id:undefined));
    },
    send(task:Task,longResult=false){
      if(task.channel==='dingtalk'){
        if(!ding)throw rejected();
        return ding.send(task,dingMessage(task,TerminalRunState.parse(task.state)));
      }
      return deliver(task,formatStatusCard({...scoped(task,'terminal'),taskState:TerminalRunState.parse(task.state)},
        longResult&&task.channel==='feishu'?resultLink(task.id):cardUrls[task.channel as keyof typeof cardUrls]));
    },
    async sendReview(task:Task){
      const url=cardUrls[task.channel as keyof typeof cardUrls];
      if(!url||task.state!=='queued'||task.approval?.state!=='pending')throw rejected();
      const receipt=await deliver(task,formatApprovalReviewCard(scoped(task,'approval'),url,slackApprovalButtons(config.slack,task)??telegramApprovalButtons(config.telegram,task)??feishuApprovalButtons(config.feishu,task)));
      if(task.channel==='feishu'&&config.feishu?.directApproval&&!receipt)throw rejected();
      return receipt;
    },
  });
}
