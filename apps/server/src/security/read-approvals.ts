import {randomUUID} from 'node:crypto';
import type {PermissionReadReview} from '@rundo/agent-drivers/node';

type Ticket=Readonly<{id:string;kind:'read';workspace:string;path:string;expiresAt:number}>;
type Pending=Readonly<{ticket:Ticket;signal:AbortSignal;settle(allowed:boolean):void}>;

/** Ephemeral by design: restarting never restores a live permission grant. */
export function createRuntimeReadApprovals(owner:string,clock=Date.now){
  const pending=new Map<string,Pending>();
  let closed=false;
  return Object.freeze({
    review(request:PermissionReadReview,signal:AbortSignal){
      const {taskId,workspace,path}=request;
      if(closed||signal.aborted||request.owner!==owner||pending.has(taskId)||pending.size>=8)
        return Promise.resolve(false);
      const ticket=Object.freeze({id:randomUUID(),kind:'read' as const,workspace,path,expiresAt:clock()+25_000});
      return new Promise<boolean>(resolve=>{
        const expire=()=>settle(false);
        const timer=setTimeout(expire,25_000);
        const settle=(allowed:boolean)=>{
          const current=pending.get(taskId);
          if(current?.ticket.id!==ticket.id)return;
          pending.delete(taskId);
          clearTimeout(timer);
          signal.removeEventListener('abort',expire);
          resolve(allowed&&!closed&&!signal.aborted&&clock()<ticket.expiresAt);
        };
        pending.set(taskId,{ticket,signal,settle});
        signal.addEventListener('abort',expire,{once:true});
        if(signal.aborted)expire();
      });
    },
    activeIds(){
      const at=clock();
      return [...pending].filter(([,row])=>!row.signal.aborted&&at<row.ticket.expiresAt).map(([id])=>id);
    },
    view(taskId:string){
      const value=pending.get(taskId);
      return value&&!value.signal.aborted&&clock()<value.ticket.expiresAt?value.ticket:undefined;
    },
    decide(taskId:string,id:string,allowed:boolean){
      const value=pending.get(taskId);
      if(!value||value.ticket.id!==id||value.signal.aborted||clock()>=value.ticket.expiresAt)return false;
      value.settle(allowed===true);
      return true;
    },
    close(){
      closed=true;
      for(const value of pending.values())value.settle(false);
    },
  });
}
