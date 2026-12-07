import { z } from 'zod';
import { ExternalScope, TerminalRunState } from '@rundo/protocol';
import type { Principal } from '@rundo/protocol';

type Destination=Readonly<Pick<ExternalScope,'channel'|'installation'>&{thread:string}>;
export type Reply={id:string; destination:Destination; text:string};
export type DeliveryClaim=ExternalScope&{id:string;token:string;taskId:string;actor:string;thread:string;taskState:TerminalRunState;attempts:number;firstAttemptAt?:number};
export type DeliverySettlement=
  | {state:'sent';receipt:string}
  | {state:'ready';dueAt:number}
  | {state:'blocked'|'gone'|'review'};
type Result<T>=T|Promise<T>;
export interface Outbox {
  claimDelivery(scope:ExternalScope,now:number,leaseMs:number,maxAttempts:number):Result<DeliveryClaim|undefined>;
  settleDelivery(id:string,token:string,settlement:DeliverySettlement):Result<boolean>;
}

const providerReply=z.discriminatedUnion('outcome',[
  z.strictObject({outcome:z.literal('sent'),receipt:z.string().trim().min(1).max(256)}),
  z.strictObject({outcome:z.literal('gone')})
]);
type ProviderReply=z.infer<typeof providerReply>;
export interface ReplyProvider {
  // Zero guarantees no retry; a positive value is an upstream deduplication window.
  // Omitted is reserved for transports that guarantee replay of the same ID.
  readonly retryWindowMs?:number;
  sendOnce(reply:Reply,signal:AbortSignal):Promise<ProviderReply>;
}

const LABELS:Record<TerminalRunState,string>={succeeded:'已完成',failed:'未完成',cancelled:'已取消'};
type Authorize=(who:Principal,to:Destination)=>Result<boolean>;

export class ExternalDispatcher {
  private readonly outbox:Outbox;
  private readonly scope:ExternalScope;
  private readonly authorize:Authorize;
  private readonly provider:ReplyProvider;
  constructor(outbox:Outbox,scope:ExternalScope,authorize:Authorize,provider:ReplyProvider){
    this.outbox=outbox;this.scope=ExternalScope.parse(scope);this.authorize=authorize;this.provider=provider;
    const window=provider.retryWindowMs;
    if(window!==undefined&&(!Number.isSafeInteger(window)||window<0))throw Error('回执重试窗口无效');
  }
  async deliverOne(now=Date.now()){
    const window=this.provider.retryWindowMs;
    const limit=window===0?1:5;
    const leaseMs=30_000,sendMs=10_000,started=performance.now();
    const claim=await this.outbox.claimDelivery(this.scope,now,leaseMs,limit);
    if(!claim)return 'idle';
    const settle=(outcome:DeliverySettlement)=>this.outbox.settleDelivery(claim.id,claim.token,outcome);
    const destination=Object.freeze({channel:claim.channel,installation:claim.installation,thread:claim.thread});
    let result:ProviderReply;
    try{
      if(!await this.authorize({tenant:claim.tenant,actor:claim.actor},destination)){
        return await settle({state:'blocked'})?'blocked':'idle';
      }
      const at=Math.max(Date.now(),now);
      // Never start a send if the claim lease or the provider replay guarantee could expire mid-call.
      if(claim.attempts>limit||performance.now()-started+sendMs>=leaseMs||
        (window!==undefined&&window>0&&(!Number.isSafeInteger(claim.firstAttemptAt)||at<claim.firstAttemptAt!||
          at+sendMs>=claim.firstAttemptAt!+window))){
        // Leave room for the provider call; no resend once its proven idempotency window is uncertain.
        return await settle({state:'review'})?'review':'idle';
      }
      // External notices carry status only. Model summaries, prompts, and local paths stay private.
      const reply={id:claim.id,destination,text:`Rundo 任务 ${claim.taskId}：${LABELS[claim.taskState]}。`};
      result=providerReply.parse(await this.provider.sendOnce(reply,AbortSignal.timeout(sendMs)));
    }catch{
      if(claim.attempts>=limit)return await settle({state:'review'})?'review':'idle';
      return await settle({state:'ready',dueAt:Math.max(Date.now(),now)+5000*2**(claim.attempts-1)})?'retry':'idle';
    }
    if(result.outcome==='gone')return await settle({state:'gone'})?'gone':'idle';
    return await settle({state:'sent',receipt:result.receipt})?'sent':'idle';
  }
}
