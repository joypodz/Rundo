import {z} from 'zod';
import {ExternalScope} from '../../../packages/protocol/src/index.ts';
import type {Reply,ReplyProvider} from '../../../packages/channels/src/index.ts';
import {formatStatusReply} from '../../../packages/channels/src/delivery/reply-format.ts';
import {parseTelegramThread} from '../../../packages/channels/src/ingress/telegram.ts';

type Rendered=ReturnType<typeof formatStatusReply>;
type SlackReply=Extract<Rendered,{provider:'slack'}>;
type TelegramReply=Extract<Rendered,{provider:'telegram'}>;
type SlackMockTransport=(path:SlackReply['path'],body:SlackReply['body'],signal:AbortSignal)=>Promise<unknown>;
type TelegramMockTransport=(method:TelegramReply['method'],body:TelegramReply['body'],signal:AbortSignal)=>Promise<unknown>;
const slackTimestamp=z.string().regex(/^[1-9][0-9]{9,12}\.[0-9]{6}$/);
const PositiveId=z.number().int().safe().positive();
const SlackConfirmation=z.object({ok:z.literal(true),channel:z.string(),ts:slackTimestamp,
  message:z.object({thread_ts:slackTimestamp})});
const TelegramConfirmation=z.object({ok:z.literal(true),result:z.object({
  message_id:PositiveId,chat:z.object({id:z.number().int().safe()}),
  message_thread_id:PositiveId.optional(),reply_to_message:z.object({message_id:PositiveId}),
})});

function validated<T extends 'slack'|'telegram'>(provider:T,scope:ExternalScope,reply:Reply):Extract<Rendered,{provider:T}>{
  const {id,destination,text}=reply;
  if(scope.channel!==provider||destination.channel!==provider||destination.installation!==scope.installation||!id.endsWith(':terminal'))
    throw Error('Mock 回执不在授权的渠道安装范围');
  const taskId=id.slice(0,-':terminal'.length);
  for(const taskState of ['succeeded','failed','cancelled'] as const){
    const candidate=formatStatusReply({...scope,id,taskId,taskState,thread:destination.thread});
    if(candidate.provider===provider&&candidate.body.text===text)return candidate as Extract<Rendered,{provider:T}>;
  }
  throw Error('Mock 回执仅支持固定任务状态通知');
}

/** Transport is supplied by a fixture; no credentials, URLs or network client in this module. */
export function mockSlackReply(scope:ExternalScope,transport:SlackMockTransport):ReplyProvider{
  const checked=ExternalScope.parse(scope);
  if(checked.channel!=='slack')throw Error('Slack 回执范围无效');
  return {retryWindowMs:0,async sendOnce(reply,signal){
    const {path,body}=validated('slack',checked,reply);
    signal.throwIfAborted();
    const proof=SlackConfirmation.safeParse(await transport(path,body,signal));
    if(!proof.success||proof.data.channel!==body.channel||proof.data.message.thread_ts!==body.thread_ts||
      proof.data.ts===body.thread_ts)throw Error('Slack 未确认原消息线程');
    return {outcome:'sent',receipt:proof.data.channel+':'+proof.data.ts};
  }};
}

export function mockTelegramReply(scope:ExternalScope,transport:TelegramMockTransport):ReplyProvider{
  const checked=ExternalScope.parse(scope);
  if(checked.channel!=='telegram')throw Error('Telegram 回执范围无效');
  return {retryWindowMs:0,async sendOnce(reply,signal){
    const {method,body}=validated('telegram',checked,reply);
    const target=parseTelegramThread(reply.destination.thread)!;
    signal.throwIfAborted();
    const proof=TelegramConfirmation.safeParse(await transport(method,body,signal));
    if(!proof.success||proof.data.result.chat.id!==target.chat||
      (proof.data.result.message_thread_id??0)!==target.topic||
      proof.data.result.reply_to_message.message_id!==target.reply||proof.data.result.message_id===target.reply)
      throw Error('Telegram 未确认原话题和回复目标');
    return {outcome:'sent',receipt:target.chat+':'+proof.data.result.message_id};
  }};
}
