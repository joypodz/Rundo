import {createHmac,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import type {Principal} from '@rundo/protocol';
import type {Task} from '@rundo/db';
import type {StatusDeliveryPort} from '@rundo/db/runtime-status-delivery';
import type {RuntimeSlackRegistration} from './slack.ts';

const id=z.string().regex(/^[A-Z0-9]{2,32}$/);
const ts=z.string().regex(/^[1-9][0-9]{9,12}\.[0-9]{6}$/);
const payload=z.object({
  type:z.literal('block_actions'),team:z.object({id}),api_app_id:id,user:z.object({id}),
  channel:z.object({id}),container:z.object({type:z.literal('message'),channel_id:id,message_ts:ts}),
  message:z.object({user:id,ts,thread_ts:ts}),
  actions:z.tuple([z.object({type:z.literal('button'),block_id:z.literal('rundo_start_review_v1'),
    action_id:z.enum(['rundo_approve_start','rundo_reject_start']),value:z.string().max(110)})]),
});
const valuePattern=/^([0-9a-f-]{36})\.([0-9a-f]{64})$/;
type Decision='approve'|'reject';
type Ledger={
  get(who:Principal,id:string):Task|undefined|Promise<Task|undefined>;
  decideApproval(who:Principal,id:string,choice:{approvalId:string;actionDigest:string;decision:Decision}):unknown|Promise<unknown>;
};

/** Buttons carry an intent binding, not an owner credential or a standalone approval. */
function proof(config:RuntimeSlackRegistration,task:Task,decision:Decision){
  if(!task.approval)throw Error('缺少审批');
  return createHmac('sha256',config.signingSecret).update(JSON.stringify(['rundo-slack-approval-v1',config.team,config.app,
    config.user,config.bot,config.channel,task.tenant,task.actor,task.installation,task.thread,task.id,task.approval.id,
    task.approval.actionDigest,task.approval.expiresAt,decision])).digest();
}

export function slackApprovalButtons(config:RuntimeSlackRegistration|undefined,task:Task){
  if(!config?.directApproval||task.channel!=='slack'||!task.approval)return undefined;
  return {approve:task.id+'.'+proof(config,task,'approve').toString('hex'),
    reject:task.id+'.'+proof(config,task,'reject').toString('hex')};
}

export function slackApprovalHandler(config:RuntimeSlackRegistration,installation:string,owner:Principal,ledger:Ledger,
  store:StatusDeliveryPort,clock=Date.now){
  return async (raw:Uint8Array,timestamp:string,signature:string)=>{
    if(!raw.length||raw.length>65_536||!/^[1-9][0-9]{9,12}$/.test(timestamp)||
      Math.abs(clock()-Number(timestamp)*1000)>300_000||!/^v0=[0-9a-f]{64}$/.test(signature))return 401;
    const expected=createHmac('sha256',config.signingSecret).update('v0:'+timestamp+':').update(raw).digest();
    if(!timingSafeEqual(expected,Buffer.from(signature.slice(3),'hex')))return 401;
    let form:URLSearchParams,parsed:ReturnType<typeof payload.safeParse>;
    try{
      form=new URLSearchParams(new TextDecoder('utf8',{fatal:true}).decode(raw));
      if(form.getAll('payload').length!==1)return 400;
      const value=JSON.parse(form.get('payload')!);
      if(value?.type!=='block_actions'||value?.actions?.[0]?.action_id==='rundo_open_workspace')return 200;
      parsed=payload.safeParse(value);
    }catch{return 400;}
    if(!parsed.success)return 400;
    const event=parsed.data,action=event.actions[0];
    if(event.team.id!==config.team||event.api_app_id!==config.app||event.user.id!==config.user||
      event.channel.id!==config.channel||event.container.channel_id!==config.channel||
      event.message.user!==config.bot||event.message.ts!==event.container.message_ts||
      event.message.ts===event.message.thread_ts)return 403;
    const [,rawId,tag]=valuePattern.exec(action.value)??[];
    const id=z.uuid().safeParse(rawId);
    if(!id.success||!tag)return 400;
    const task=await ledger.get(owner,id.data);
    const decision=action.action_id==='rundo_approve_start'?'approve':'reject';
    if(!task||!task.approval||task.channel!=='slack'||task.installation!==installation||
      task.thread!==config.channel+':'+event.message.thread_ts||
      !timingSafeEqual(proof(config,task,decision),Buffer.from(tag,'hex'))||
      !await store.matchesApprovalCard(owner,task.id,event.message.ts))return 409;
    // The shared ledger locks the exact gate, checks expiry, and makes same-decision retries idempotent.
    try{
      return await ledger.decideApproval(owner,task.id,{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision})?200:409;
    }catch{return 409;}
  };
}
