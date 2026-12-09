import {z} from 'zod';
import {ExternalScope} from '@rundo/protocol';
import type {Reply,ReplyProvider} from '../index.ts';
import {formatStatusReply} from './reply-format.ts';

const MessageId=z.string().regex(/^om_[A-Za-z0-9_-]{2,96}$/);
const Confirmation=z.object({code:z.literal(0),data:z.object({
  message_id:MessageId,root_id:MessageId.optional(),parent_id:MessageId.optional(),
})});
type FeishuBody={msg_type:'text';reply_in_thread:true;content:string;uuid:string};
export type FeishuReplyTransport=(path:string,body:FeishuBody,signal:AbortSignal)=>Promise<unknown>;

/** An injected transport is required. This module does not read credentials or access the network. */
export class FeishuReplyAdapter implements ReplyProvider {
  readonly retryWindowMs=3_600_000;
  private readonly scope:ExternalScope;
  private readonly transport:FeishuReplyTransport;
  constructor(scope:ExternalScope,transport:FeishuReplyTransport){
    this.scope=ExternalScope.parse(scope);
    if(this.scope.channel!=='feishu')throw Error('飞书回执安装范围无效');
    this.transport=transport;
  }
  async sendOnce(reply:Reply,signal:AbortSignal){
    const {destination,id}=reply;
    if(destination.channel!=='feishu'||destination.installation!==this.scope.installation||!id.endsWith(':terminal'))
      throw Error('飞书回执路由超出授权范围');
    const taskId=id.slice(0,-':terminal'.length);
    let intent:ReturnType<typeof formatStatusReply>|undefined;
    for(const taskState of ['succeeded','failed','cancelled'] as const){
      const candidate=formatStatusReply({id,taskId,tenant:this.scope.tenant,
        installation:destination.installation,channel:destination.channel,thread:destination.thread,taskState});
      if(candidate.provider==='feishu'&&JSON.parse(candidate.body.content).text===reply.text){intent=candidate;break;}
    }
    if(!intent||intent.provider!=='feishu')throw Error('飞书回执内容未通过状态通知校验');
    signal.throwIfAborted();
    const proof=Confirmation.safeParse(await this.transport(intent.path,intent.body,signal));
    const root=destination.thread.split(':')[1];
    if(!proof.success||!(proof.data.data.root_id===root||proof.data.data.parent_id===root)||
      (proof.data.data.root_id!==undefined&&proof.data.data.root_id!==root))
      throw Error('飞书未确认原线程回执');
    return {outcome:'sent' as const,receipt:proof.data.data.message_id};
  }
}
