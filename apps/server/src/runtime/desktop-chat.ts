import {randomUUID} from 'node:crypto';
import type {DesktopChatRequest} from '@rundo/core';

// A pairing owns only tasks created here, never the IDs shown by the activity drawer.
export function desktopChatSession(call:(path:string,body?:object)=>Promise<Response>,current:()=>boolean,executor='本机默认 Agent'){
  type Entry={messageId:string;text:string;task?:string;decisionAttempted?:boolean;review?:{token:string;approvalId:string;actionDigest:string}};
  const entries=new Map<string,Entry>();
  const base='/v1/runtime/tasks';
  type TaskReply={duplicate?:boolean;task?:{id:string;state:string;approval?:{id:string;actionDigest:string;state:string;expiresAt:number};
    promptReview?:{text:string;actionDigest:string};registrationUnavailable?:boolean;privateRulesUnavailable?:boolean;
    operationPending?:boolean;planPending?:boolean}};
  type OutputReply={chunks?:{seq:number;text:string}[];incomplete?:boolean};
  const inactive={ok:false,reason:'unavailable'};
  async function read<T>(path:string,body?:object){
    if(!current())return;
    const res=await call(path,body);
    if(res.ok&&current())return await res.json() as T;
  }
  return async (request:DesktopChatRequest)=>{
    if(!current())return inactive;
    const {ref}=request;
    if(request.type==='chat-submit'){
      if(entries.has(ref)||entries.size>=20)return {ok:false,reason:'limit'};
      // Reserve before await; an uncertain write is resolved by receipt only, never replayed.
      const entry:Entry={messageId:randomUUID(),text:request.text};
      entries.set(ref,entry);
      // A reserved reference is not a task receipt. On an ambiguous transport
      // outcome, preserve the same message ID for the read-only receipt lookup.
      const data=await read<TaskReply>(base,{messageId:entry.messageId,text:entry.text}).catch(()=>undefined);
      if(typeof data?.task?.id==='string'&&data.duplicate===false)entry.task=data.task.id;
      return entry.task?{ok:true,receipt:'recorded'}:{ok:false,reason:'unconfirmed'};
    }
    const entry=entries.get(ref);
    if(!entry)return {ok:false,reason:'unknown'};
    if(!entry.task&&request.type==='chat-read'){
      const receipt=await read<{taskId?:string}>(base+'/submission-receipt?messageId='+entry.messageId);
      if(typeof receipt?.taskId==='string')entry.task=receipt.taskId;
    }
    if(!entry.task)return {ok:false,reason:'unconfirmed'};
    const path=base+'/'+entry.task;
    if(request.type==='chat-approve'){
      const review=entry.review;
      if(!review||review.token!==request.review)return {ok:false,reason:'unconfirmed'};
      // Never retry the decision from the desktop. Read the authoritative state afterward.
      entry.review=undefined;entry.decisionAttempted=true;
      const response=await read(path+'/approval',{approvalId:review.approvalId,actionDigest:review.actionDigest,decision:'approve'});
      return response?{ok:true}:{ok:false,reason:'unconfirmed'};
    }
    const data=await read<TaskReply>(path);
    const task=data?.task;
    if(!task||task.id!==entry.task)return inactive;
    const approval=task.approval;
    const pending=task.state==='queued'&&approval?.state==='pending';
    // The digest seals the exact prompt. Entries with unseen additions or special approval
    // scope stay in the Web review; the desktop never grants full access or file permission.
    if(pending&&!entry.decisionAttempted&&task.promptReview?.text===entry.text&&task.promptReview?.actionDigest===approval.actionDigest&&
      !task.registrationUnavailable&&!task.privateRulesUnavailable){
      if(!entry.review||entry.review.actionDigest!==approval.actionDigest||entry.review.approvalId!==approval.id)
        entry.review={token:randomUUID().replaceAll('-',''),approvalId:approval.id,actionDigest:approval.actionDigest};
    }else entry.review=undefined;
    const output=await read<OutputReply>(path+'/output?after='+request.after);
    if(!output)return inactive;
    const chunk=output.chunks?.[0];
    const text=typeof chunk?.text==='string'?chunk.text:'';
    if(request.offset&&(!chunk||request.offset>=text.length))return inactive;
    let end=Math.min(text.length,request.offset+1800);
    // Keep UTF-16 surrogate pairs whole while bounding even escaped JSON frames.
    if(end<text.length&&text.charCodeAt(end)>=0xdc00&&text.charCodeAt(end)<=0xdfff)end--;
    return {ok:true,receipt:'recorded',executor:executor.slice(0,120),state:task.state,pending,expiresAt:pending?approval.expiresAt:undefined,
      review:entry.review?.token,attention:task.operationPending===true||task.planPending===true,
      ...(chunk?{chunk:{seq:chunk.seq,text:text.slice(request.offset,end),offset:end<text.length?end:0}}:{}),
      incomplete:output.incomplete===true};
  };
}
