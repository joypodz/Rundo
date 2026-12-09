import type {Principal} from '@rundo/protocol';
import type {RuntimeExternalSources} from '@rundo/db';
import {runtimeIntakeChannels,type IntakeReceipt,type IntakeAvailability} from '@rundo/db/runtime-intake-receipts';
import type {channelStatusSender} from './runtime-channel-status.ts';
import {localExecutionStatus,type LocalExecutionAvailable} from './runtime-execution-availability.ts';

type Sender=NonNullable<ReturnType<typeof channelStatusSender>>;
type Maybe<T>=T|Promise<T>;
type Store=Readonly<{
  take(owner:Principal,sources:RuntimeExternalSources,now:number):Maybe<IntakeReceipt|undefined>;
  settle(owner:Principal,id:string,state:'sent'|'review'):Maybe<void>;
}>;

export function intakeNotice(sender:Sender|undefined,check:LocalExecutionAvailable|undefined,owner:Principal,channel:string):IntakeAvailability|undefined{
  if(!sender?.intakeAvailable(channel))return;
  const local=localExecutionStatus(check,owner);
  return local==='no_executor'||local==='unknown'?'local_unavailable':'accepted';
}

export function intakeReceiptPump(sender:Sender|undefined,store:Store,owner:Principal,sources:RuntimeExternalSources,
  paused:()=>Maybe<readonly string[]|undefined>,clock=Date.now){
  const enabled=runtimeIntakeChannels.filter(channel=>sources[channel]&&sender?.intakeAvailable(channel));
  let active:Promise<void>|undefined,closed=false;
  async function dispatch(){
    const disabled=await paused();
    const allowed:RuntimeExternalSources={};
    for(const channel of enabled)if(!disabled?.includes(channel))allowed[channel]=sources[channel];
    if(closed||!Object.keys(allowed).length)return;
    const receipt=await store.take(owner,allowed,clock());
    if(!receipt||!sender)return;
    if(closed){await store.settle(owner,receipt.id,'review');return;}
    let status:'sent'|'review'='review';
    try{await sender.sendIntake(receipt);status='sent';}catch{/* A provider timeout is not permission to resend. */}
    await store.settle(owner,receipt.id,status);
  }
  return {
    kick(){
      if(!closed&&enabled.length&&!active)
        // Network delivery never delays webhook acknowledgement or the execution loop.
        active=dispatch().catch(()=>{/* A recorded reservation still fences re-delivery. */}).finally(()=>{active=undefined;});
    },
    close(){closed=true;return active;},
  };
}
