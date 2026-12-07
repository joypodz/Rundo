import { randomUUID } from 'node:crypto';
import type { Incoming, Route } from '../core/contracts.ts';
import type { Store } from '../storage/sqlite-store.ts';

type Scope = { channel:'github'|'feishu'; account:string };
type Destination = Readonly<Scope & Pick<Route,'conversation'|'thread'>>;
export type Reply = {id:string; destination:Destination; text:string};
type Delivery = 'sent'|'gone'|'blocked'|'retry'|'review'|'idle';
type Claim = Destination & { id:string; task_id:string; task_state:string; attempts:number };
type Policy = { accept(input:Incoming):boolean; deliver(destination:Destination):boolean };
export interface IdempotentProvider {
  // Must preserve the outbound ID across ambiguous failures and prove that replay
  // cannot create a duplicate, including simultaneous retries of the same key.
  sendOnce(reply:Reply, signal:AbortSignal):Promise<{status:'sent';receipt:string}|{status:'gone'}>;
}

const MAX_ATTEMPTS=6;
const LEASE_MS=30_000;
const SEND_TIMEOUT_MS=10_000;
const taskLabels=new Map([
  ['succeeded','已完成'],['failed','未完成'],['cancelled','已取消'],['needs_review','待核对']
]);
const key=(value:string)=>typeof value==='string' && value.length>0 && value.length<=256 && value.trim()===value;

// No production transport is registered. Platform signatures and event normalization
// must be verified by a trusted adapter before calling this in-process interface.
export class ExternalChannel {
  private readonly store:Store;
  private readonly scope:Scope;
  private readonly policy:Policy;
  private readonly provider:IdempotentProvider;
  constructor(store:Store,scope:Scope,policy:Policy,provider:IdempotentProvider){
    this.store=store;
    this.scope={...scope};
    this.policy=policy;
    this.provider=provider;
  }
  receiveVerified(input:Incoming){
    const {route,messageId,text}=input;
    if(route.channel!==this.scope.channel || route.account!==this.scope.account ||
      ![route.account,route.conversation,route.thread,route.sender,messageId].every(key) ||
      typeof text!=='string' || !text.trim() || text.length>4000 || !this.policy.accept(input))return undefined;
    return this.store.submit({...input,text:text.trim()},'demo',10,null,false,true);
  }
  private claim(now:number){
    return this.store.tx(()=>{
      const db=this.store.db;
      const scoped='task_id IN (SELECT task_id FROM external_sources WHERE channel=? AND account=?)';
      db.prepare(`UPDATE external_outbox SET state='review',token=NULL,lease_until=NULL
        WHERE ${scoped} AND state='leased' AND lease_until<=? AND attempts>=?`)
        .run(this.scope.channel,this.scope.account,now,MAX_ATTEMPTS);
      const row=db.prepare(`SELECT o.id,o.task_id,o.task_state,o.attempts,s.channel,s.account,s.conversation,s.thread
        FROM external_outbox o JOIN external_sources s ON s.task_id=o.task_id
        WHERE s.channel=? AND s.account=? AND ((o.state='ready' AND o.due_at<=?) OR (o.state='leased' AND o.lease_until<=?))
        ORDER BY o.due_at,o.rowid LIMIT 1`).get(this.scope.channel,this.scope.account,now,now) as unknown as Claim|undefined;
      if(!row)return undefined;
      const token=randomUUID();
      db.prepare("UPDATE external_outbox SET state='leased',token=?,lease_until=?,attempts=attempts+1 WHERE id=?")
        .run(token,now+LEASE_MS,row.id);
      return {...row,attempts:row.attempts+1,token};
    });
  }
  async deliverOne(now=Date.now()):Promise<Delivery>{
    const row=this.claim(now);
    if(!row)return 'idle';
    const {channel,account,conversation,thread}=row;
    const destination=Object.freeze({channel,account,conversation,thread});
    const settle=(state:'ready'|'sent'|'gone'|'blocked'|'review',receipt:string|null=null,due=now)=>
      this.store.db.prepare(`UPDATE external_outbox SET state=?,receipt=?,due_at=?,token=NULL,lease_until=NULL
        WHERE id=? AND token=? AND state='leased'`).run(state,receipt,due,row.id,row.token).changes===1;

    let result:Awaited<ReturnType<IdempotentProvider['sendOnce']>>;
    try{
      if(!this.policy.deliver(destination))return settle('blocked')?'blocked':'idle';
      const label=taskLabels.get(row.task_state);
      if(!label)return settle('review')?'review':'idle';
      // Fixed receipt only. The task prompt, model output and local paths never leave this boundary.
      result=await this.provider.sendOnce({id:row.id,destination,text:`Rundo 任务 ${row.task_id}：${label}。`},AbortSignal.timeout(SEND_TIMEOUT_MS));
      if(result.status!=='gone' && (result.status!=='sent' || !key(result.receipt)))throw new Error('Missing delivery receipt');
    }catch{
      if(row.attempts>=MAX_ATTEMPTS)return settle('review')?'review':'idle';
      const backoff=5_000*2**(row.attempts-1);
      return settle('ready',null,Math.max(now,Date.now())+backoff)?'retry':'idle';
    }
    return settle(result.status,result.status==='sent'?result.receipt:null)?result.status:'idle';
  }
}
