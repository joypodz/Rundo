import {createHash} from 'node:crypto';
import {quickQuestion,answerQuickQuestion,originChannels,originReplyMode,originReplyQueue,privateReplyText,type Audience,type OriginChannel,type OriginRoute} from '@rundo/core';
import type {Inbound,Principal} from '@rundo/protocol';
import type {OriginScope,OriginStore} from '@rundo/db/runtime-origins';
import type {StatusDeliveryPort} from '@rundo/db/runtime-status-delivery';
import {dingTalkInstallation} from './dingtalk.ts';
import type {RuntimeChannelRegistration} from './channel-intake.ts';
import type {channelStatusSender} from './channel-status.ts';

type Registration=Readonly<{workspace:string;configurationRevision:string}>;
type Delivery={sender:NonNullable<ReturnType<typeof channelStatusSender>>;store:StatusDeliveryPort};

/** Stable installation and principal identities only. Rotating a token does
 * not grant a new destination, and a new configuration cannot opt old work in. */
export function originSetup(config:RuntimeChannelRegistration,owner:Principal,driver:string,registration:Registration|undefined,workspace:string,
  pending?:()=>readonly string[]){
  const bindings:OriginScope['bindings']={};
  const {slack:s,feishu:f,telegram:t,dingtalk:d}=config;
  const identities={
    slack:s&&[s.team,s.app,s.user,s.bot,s.channel],
    feishu:f&&[f.installation,f.app,f.tenant,f.bot,f.user,f.chat],
    telegram:t&&[t.installation,t.bot,t.user,t.chat,t.topic],
    dingtalk:d&&[d.installation,d.clientId,d.corpId,d.staffId,d.direct,[...d.groups].sort()],
  };
  for(const channel of originChannels){
    const identity=identities[channel];
    if(identity)bindings[channel]=createHash('sha256').update(JSON.stringify([
      'rundo-origin-v1',owner.tenant,owner.actor,driver,workspace,registration?.configurationRevision,channel,identity,
    ])).digest('hex');
  }
  const automatic={slack:s?.autoReply,feishu:f?.autoReply,telegram:t?.autoReply,dingtalk:d?.autoReply};
  const scope={owner,workspace,driver,bindings:Object.freeze(bindings),automatic,groupNames:d?.groupNames,pending};
  function route(event:Inbound,audience:Audience='group'):OriginRoute|undefined{
    const channel=event.channel as OriginChannel,binding=bindings[channel];
    if(!binding)return;
    return {binding,audience,mode:originReplyMode(channel,audience,config[channel]?.autoReply)};
  }
  return {scope,route};
}

export function originReplies(config:RuntimeChannelRegistration,scope:OriginScope,store:OriginStore,delivery:Delivery|undefined,
  paused:()=>Promise<readonly string[]|undefined>,clock=Date.now){
  const channels=originChannels.filter(ch=>config[ch]?.autoReply&&delivery?.sender.available(ch));
  const results=originReplyQueue(channels,async(channel,open)=>{
    const allowed=async()=>open()&&!(await paused())?.includes(channel)&&open();
    if(!delivery||!await allowed())return;
    const requested=config[channel]?.autoReply;
    const claim=await store.take(channel,clock(),requested==='answer');
    if(!claim)return;
    return async()=>{
      const {task,route,facts}=claim;
      let status:'sent'|'review'='review',kind:'status'|'answer'='status';
      try{
        if(task.channel!==channel||route.binding!==scope.bindings[channel]||!delivery.sender.stillBound(task))return;
        const current=originReplyMode(channel,route.audience,requested);
        if(current==='manual')return;
        const answer=current==='answer'?privateReplyText(route,facts):undefined;
        await delivery.sender.sendOrigin(task,answer,allowed);
        if(answer)kind='answer';
        status='sent';
      }catch{/* The provider may already have received the message. */}
      finally{
        await delivery.store.settle(scope.owner,task.id,status);
        if(status==='sent')await store.confirmed(task.id,channel,kind);
      }
    };
  });
  // A slow result submission must not hold a read-only /status behind it.
  const ding=config.dingtalk&&dingTalkInstallation(config.dingtalk);
  const answers=originReplyQueue(ding?['dingtalk']:[],async(channel,open)=>{
    const allowed=async()=>open()&&!(await paused())?.includes(channel)&&open();
    if(!delivery||!ding||!await allowed())return;
    const next=await store.takeQuestion(clock());
    if(!next)return;
    return async()=>{
      let status:'sent'|'review'='review';
      try{
        const counts=next.kind==='status'?await store.summary(next.thread):[];
        const count=(lane:'attention'|'running')=>counts.reduce((n,x)=>n+(x.lane===lane?x.count:0),0);
        const text=answerQuickQuestion(next.kind,count('attention'),count('running'));
        await delivery.sender.answerQuestion(ding,next.thread,text,allowed);
        status='sent';
      }catch{/* Unknown delivery is not retried. */}
      finally{await store.settleQuestion(next.key,status);}
    };
  });
  return {
    async question(event:Inbound){
      if(!ding||event.channel!=='dingtalk'||event.installation!==ding)return false;
      const kind=quickQuestion(event.text);
      if(!kind)return false;
      if(await store.enqueueQuestion(event,kind,clock()))answers.kick();
      return true;
    },
    kick(){results.kick();answers.kick();},
    intake:{bound:store.bound,settled:results.kick},
    close:()=>Promise.all([results.close(),answers.close()]),
  };
}
