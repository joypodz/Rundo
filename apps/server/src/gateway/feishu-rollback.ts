import type {Inbound,Principal} from '@rundo/protocol';
import type {Task} from '@rundo/db';
import type {StatusDeliveryPort} from '@rundo/db/runtime-status-delivery';
import type {channelStatusSender} from './channel-status.ts';

export function rollbackTaskEnded(task:Task){
  return Boolean(task.externalId&&task.approval?.state==='approved'&&!task.cancelPending&&
    (task.state==='succeeded'||task.state==='failed'));
}

export async function sendFeishuRollbackLink(config:Readonly<{
  who:Principal;event:Inbound;task:Task|undefined;driverId:string;
  sender:NonNullable<ReturnType<typeof channelStatusSender>>;store:StatusDeliveryPort;
}>){
  const {who,event,task,driverId,sender,store}=config;
  if(!task||!sender.rollbackAvailable()||event.channel!=='feishu'||task.channel!=='feishu'||
    task.driverId!==driverId||task.tenant!==who.tenant||task.actor!==who.actor||
    task.installation!==event.installation||task.thread!==event.thread||!rollbackTaskEnded(task))return;
  if(!await store.reserveRollback(who,task))return;
  try{
    await sender.sendRollbackReview(task);
    await store.settle(who,task.id,'sent','rollback');
  }catch{
    // An ambiguous outbound result is not permission to send a second card.
    await store.settle(who,task.id,'review','rollback');
  }
}
