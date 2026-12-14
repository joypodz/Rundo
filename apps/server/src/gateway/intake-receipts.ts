import {originReplyQueue,type OriginChannel} from '@rundo/core';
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
  paused:()=>Maybe<readonly string[]|undefined>,clock=Date.now,
  origin?:Readonly<{bound:(receipt:IntakeReceipt)=>Promise<boolean>;settled:(channel:OriginChannel)=>void}>){
  const enabled=runtimeIntakeChannels.filter(channel=>sources[channel]&&sender?.intakeAvailable(channel));
  let editing:Promise<void>|undefined,closed=false;
  const receipts=originReplyQueue(enabled,async(channel,open)=>{
    if(!sender||!open()||(await paused())?.includes(channel)||!open())return;
    const receipt=await store.take(owner,{[channel]:sources[channel]},clock());
    if(!receipt)return;
    return async()=>{
      const allowed=async()=>open()&&!(await paused())?.includes(channel)&&open();
      let status:'sent'|'review'='review',child:string|undefined;
      try{
        if(receipt.channel===channel&&(!origin||await origin.bound(receipt))&&await allowed()){
          child=await sender.sendIntake(receipt,allowed);
          status='sent';
        }
      }catch{/* A provider timeout is not permission to resend. */}
      await store.settle(owner,receipt.id,status);
      origin?.settled(channel);
      // Only edit a confirmed child, never guess its ID after a crash.
      if(status==='sent'&&child&&sender.liveBinding&&receipt.channel==='feishu')
        await store.liveCards.bind(owner,receipt,child,sender.liveBinding,clock());
    };
  });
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
      // Runtime delivery never delays inbound ACK or worker dispatch.
      receipts.kick();
      return enabled.length||editing?Promise.all([receipts.drain(),editing]):undefined;
    },
    close(){closed=true;return Promise.all([receipts.close(),editing]);},
  };
}
