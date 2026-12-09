import {createHmac,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import type {Task} from '@rundo/db';
import type {StatusDeliveryPort} from '@rundo/db/runtime-status-delivery';
import type {FeishuIngress} from '@rundo/channels/feishu-ingress';
import type {RuntimeChannelRegistration} from './channel-intake.ts';
import type {Principal} from '@rundo/protocol';

type Registration=NonNullable<RuntimeChannelRegistration['feishu']>;
type Decision='approve'|'reject';
type Ledger={
  get(who:Principal,id:string):Task|undefined|Promise<Task|undefined>;
  decideApproval(who:Principal,id:string,choice:{approvalId:string;actionDigest:string;decision:Decision}):unknown|Promise<unknown>;
};
const value=/^([a-f0-9-]{36})\.([0-9a-f]{64})$/;
function proof(config:Registration,task:Task,decision:Decision){
  if(!task.approval)throw Error('缺少审批');
  return createHmac('sha256',config.encryptKey).update(JSON.stringify(['rundo-feishu-approval-v1',
    config.app,config.tenant,config.user,config.bot,config.chat,task.tenant,task.actor,task.installation,task.thread,
    task.id,task.approval.id,task.approval.actionDigest,task.approval.expiresAt,decision])).digest();
}
export function feishuApprovalButtons(config:Registration|undefined,task:Task){
  if(!config?.directApproval||task.channel!=='feishu'||!task.approval)return undefined;
  return {approve:task.id+'.'+proof(config,task,'approve').toString('hex'),
    reject:task.id+'.'+proof(config,task,'reject').toString('hex')};
}
export async function feishuApproval(config:Registration,installation:string,ledger:Ledger,store:StatusDeliveryPort,
  event:Extract<FeishuIngress,{kind:'approval'}>){
  const [,rawId,tag]=value.exec(event.value)??[];
  const id=z.uuid().safeParse(rawId);
  if(!id.success||!tag)return false;
  const task=await ledger.get(event.actor,id.data);
  if(!task?.approval||task.channel!=='feishu'||task.installation!==installation||
    task.thread.split(':')[0]!==event.chatId||
    !timingSafeEqual(proof(config,task,event.decision),Buffer.from(tag,'hex'))||
    !await store.matchesApprovalCard(event.actor,task.id,event.messageId))return false;
  try{return Boolean(await ledger.decideApproval(event.actor,task.id,{approvalId:task.approval.id,
    actionDigest:task.approval.actionDigest,decision:event.decision}));}catch{return false;}
}
