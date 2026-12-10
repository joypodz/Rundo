import type {Principal} from '@rundo/protocol';
import type {RuntimeExternalSources} from '@rundo/db';
import {runtimeIntakeChannels,type IntakeReceipt,type IntakeAvailability,type LiveCards} from '@rundo/db/runtime-intake-receipts';
import type {channelStatusSender} from './channel-status.ts';
import {localExecutionStatus,type LocalExecutionAvailable} from '../runtime/execution-availability.ts';

type Sender=NonNullable<ReturnType<typeof channelStatusSender>>;
type Maybe<T>=T|Promise<T>;
type Store=Readonly<{
  liveCards:LiveCards;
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
  let active:Promise<void>|undefined,editing:Promise<void>|undefined,closed=false;
  async function dispatch(){
    const disabled=await paused();
    const allowed:RuntimeExternalSources={};
    for(const channel of enabled)if(!disabled?.includes(channel))allowed[channel]=sources[channel];
    if(closed||!Object.keys(allowed).length)return;
    const receipt=await store.take(owner,allowed,clock());
    if(!receipt||!sender)return;
    if(closed){await store.settle(owner,receipt.id,'review');return;}
    let status:'sent'|'review'='review';
    let child:string|undefined;
    try{child=await sender.sendIntake(receipt);status='sent';}catch{/* A provider timeout is not permission to resend. */}
    await store.settle(owner,receipt.id,status);
    // A crash after a successful reply but before recording its id must never send it again
    // or guess which message to edit. All other channels and plain-text notices remain immutable.
    if(status==='sent'&&child&&sender.liveBinding&&receipt.channel==='feishu')
      await store.liveCards.bind(owner,receipt,child,sender.liveBinding,clock());
  }
  async function updateCard(){
    const binding=sender?.liveBinding,installation=sources.feishu;
    if(!binding||!installation||closed||(await paused())?.includes('feishu'))return;
    const card=await store.liveCards.take(owner,installation,binding,clock());
    if(!card)return;
    let confirmed=false;
    try{if(!closed&&!(await paused())?.includes('feishu')){await sender.patchLiveCard(card);confirmed=true;}}
    finally{await store.liveCards.settle(owner,card,confirmed,clock());}
  }
  return {
    kick(){
      if(!closed&&sender?.liveBinding&&!editing)
        editing=updateCard().catch(()=>{/* Reservation survives an ambiguous edit. */}).finally(()=>{editing=undefined;});
      if(!closed&&enabled.length&&!active)
        // Network delivery never delays webhook acknowledgement or the execution loop.
        active=dispatch().catch(()=>{/* A recorded reservation still fences re-delivery. */}).finally(()=>{active=undefined;});
      // The runtime does not await this work; an explicit drain can await the same in-flight writes.
      return active||editing?Promise.all([active,editing]):undefined;
    },
    close(){closed=true;return Promise.all([active,editing]);},
  };
}
