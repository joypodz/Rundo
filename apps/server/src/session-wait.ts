import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
import type {Principal} from '@rundo/protocol';
import type {Ledger} from '@rundo/db';

const terminal=new Set(['succeeded','failed','cancelled']);
export const WaitRequest=z.strictObject({
  ids:z.array(z.uuid()).min(1).max(8).refine(ids=>new Set(ids).size===ids.length),
  seconds:z.number().int().min(0).max(10),
});
type WaitRequest=z.infer<typeof WaitRequest>;
export class WaitLimit extends Error {}

export function makeSessionWait(ledger:Ledger){
  const held=new Map<string,number>();
  let total=0;
  return async(who:Principal,root:string,input:WaitRequest,signal:AbortSignal)=>{
    const snapshot=()=>{
      const nodes=ledger.taskTree(who,root);
      const children=new Map(nodes.filter(node=>node.depth!==0).map(node=>[node.id,node]));
      const target=input.ids.map(id=>children.get(id));
      // A wait is rooted in the authorized tree, not a global task-by-ID lookup.
      if(target.some(node=>!node))return undefined;
      const tasks=target.map(node=>({id:node!.id,state:String(node!.state)}));
      return {tasks,complete:tasks.every(task=>terminal.has(task.state))};
    };
    let state=snapshot();
    if(!state||state.complete||input.seconds===0)return state;
    const principal=JSON.stringify([who.tenant,who.actor]);
    if(total>=16||(held.get(principal)??0)>=2)throw new WaitLimit();
    held.set(principal,(held.get(principal)??0)+1);total++;
    try{
      const deadline=performance.now()+input.seconds*1000;
      for(;;){
        const remaining=deadline-performance.now();
        if(remaining<=0||signal.aborted)return state;
        try{await delay(Math.min(200,remaining),undefined,{signal});}
        catch(error){if(signal.aborted)return state;throw error;}
        state=snapshot();
        if(!state||state.complete)return state;
      }
    }finally{
      const rest=held.get(principal)!-1;
      if(rest)held.set(principal,rest);else held.delete(principal);
      total--;
    }
  };
}
