import {maxLocalRuns} from './scheduling.ts';

type Owner=Readonly<{tenant:string;actor:string}>;
type Operation=Readonly<{command:string;network?:string}>;
export type CommandCheck=Owner&Operation&Readonly<{taskId:string;workspace:string;externalId:string}>;
type Ticket=Operation&Readonly<{id:string;expiresAt:number;workspace:string}>;
type Pending=Readonly<{check:CommandCheck;ticket:Ticket;signal:AbortSignal;settle(ok:boolean):void}>;
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const identifier=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(v);

/** Only a Codex command request with an exact one-use option can cross the
 * local review boundary. No title, reason, tool payload or permission bundle
 * is a substitute for a complete, displayable command. */
export function projectCommandReview(request:unknown,root:string){
  if(!object(request)||!object(request.subject)||request.subject.type!=='tool_call')return;
  const call=request.subject.toolCall;
  if(!object(call)||call.kind!=='execute'||call.status!=='pending'||!identifier(call.toolCallId))return;
  const args=call.rawInput;
  if(!object(args)||args.cwd!==root||Object.keys(args).some(k=>!['command','cwd','url'].includes(k)))return;
  const {command,url}=args;
  if(typeof command!=='string'||!command.trim()||command.length>2048||/[\p{C}\p{Zl}\p{Zp}]/u.test(command))return;
  if(url!==undefined&&(typeof url!=='string'||url.length>300||!/^https?:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?$/i.test(url)))return;
  const options=request.options;
  if(!Array.isArray(options)||!options.length||options.length>12||
    options.some(o=>!object(o)||!identifier(o.optionId))||new Set(options.map(o=>o.optionId)).size!==options.length)return;
  const once=options.filter(o=>o.kind==='allow_once');
  if(once.length!==1||once[0].optionId!=='allow_once'||!options.some(o=>o.kind==='reject_once'))return;
  return {callId:call.toolCallId,operation:Object.freeze({command,...(url?{network:url}:{})})};
}

/** A decision resolves only the waiting request on its original live writer.
 * No replay across tasks, handles, cancellation, expiry or restart. */
export function operationReviews(owner:Owner,issue:()=>string,clock:()=>number=Date.now){
  const pending=new Map<string,Pending>();
  let closed=false;
  function live(item:Pending){
    return !closed&&!item.signal.aborted&&clock()<item.ticket.expiresAt;
  }
  function forRun(who:Owner,id:string,externalId:string|null){
    const item=pending.get(id);
    if(!item||!live(item)||item.check.tenant!==who.tenant||item.check.actor!==who.actor||item.check.externalId!==externalId)return;
    return item;
  }
  return Object.freeze({
    review(check:CommandCheck,signal:AbortSignal){
      if(closed||signal.aborted||pending.has(check.taskId)||pending.size>=maxLocalRuns||
         check.tenant!==owner.tenant||check.actor!==owner.actor)return Promise.resolve(false);
      const ticket=Object.freeze({id:issue(),workspace:check.workspace,expiresAt:clock()+45_000,
        command:check.command,...(check.network?{network:check.network}:{})});
      return new Promise<boolean>(resolve=>{
        const cancel=()=>settle(false);
        const timer=setTimeout(cancel,45_000);
        function settle(ok:boolean){
          const item=pending.get(check.taskId);
          if(!item||item.ticket!==ticket)return;
          pending.delete(check.taskId);
          clearTimeout(timer);signal.removeEventListener('abort',cancel);
          resolve(ok===true&&live(item));
        }
        pending.set(check.taskId,{check,ticket,signal,settle});
        signal.addEventListener('abort',cancel,{once:true});
        if(signal.aborted)cancel();
      });
    },
    activeIds(){return [...pending].filter(([,item])=>live(item)).map(([id])=>id);},
    view(who:Owner,id:string,externalId:string|null){return forRun(who,id,externalId)?.ticket;},
    decide(who:Owner,id:string,externalId:string|null,ticketId:string,allow:boolean){
      const item=forRun(who,id,externalId);
      if(!item||item.ticket.id!==ticketId)return false;
      item.settle(allow);return true;
    },
    close(){closed=true;for(const item of pending.values())item.settle(false);},
  });
}
