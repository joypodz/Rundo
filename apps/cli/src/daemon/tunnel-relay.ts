import {once} from 'node:events';
import {setTimeout as pause} from 'node:timers/promises';
import {type tunnelClient,type TunnelCommand} from './sse-post-client.ts';
import {tunnelBatchSender,tunnelOutbox} from './tunnel-outbox.ts';

type Transport=ReturnType<typeof tunnelClient>;
type Decision='refused'|'accepted';
type Observation='running'|'succeeded'|'failed'|'cancelled';
type ReadObservation=()=>Promise<Observation|undefined>;
const bad=()=>Error('设备命令结果尚不确定，未自动重派');

export function tunnelRelay(transport:Transport,options:Readonly<{
  lastCommand:number;lastEvent:number;
  observe?(command:Readonly<TunnelCommand>):ReadObservation|undefined;
  apply(command:Readonly<TunnelCommand>,stop:AbortSignal):Promise<Decision>;
}>){
  if(!Number.isSafeInteger(options.lastCommand)||options.lastCommand<0)throw bad();
  const outbox=tunnelOutbox(options.lastEvent);
  const post=tunnelBatchSender(outbox,(events,signal)=>transport.post(events,signal));
  let commandCursor=options.lastCommand,used=false;
  return Object.freeze({
    get lastCommand(){return commandCursor;},
    async run(signal:AbortSignal){
      if(used)throw bad();
      used=true;
      const own=new AbortController();
      const stop=AbortSignal.any([own.signal,signal]);
      let operationalFailure:unknown;
      const hold=async(ms:number)=>{try{await pause(ms,undefined,{signal:stop});}catch{/* caller checks stop */}};
      let changed=new AbortController();
      const enqueue=(kind:Decision|Observation,taskId:string)=>{
        outbox.put({kind,taskId});
        const notify=changed;changed=new AbortController();notify.abort();
      };
      // At most one bounded read-only watcher per accepted binding; it never creates cloud commands.
      const watching=new Map<string,Promise<void>>();
      function watch(command:TunnelCommand){
        if(watching.has(command.taskId)||watching.size>=32)return;
        const read=options.observe?.(command);
        if(!read)return;
        watching.set(command.taskId,(async()=>{
          const deadline=performance.now()+180_000;
          let last:Observation|undefined;
          while(!stop.aborted&&performance.now()<deadline){
            let current:Observation|undefined;
            try{current=await read();}catch{/* A failed read is not a terminal result. */}
            if(stop.aborted)return;
            if(current&&current!==last){
              if(!outbox.canAccept())return;
              enqueue(current,command.taskId);
              last=current;
              if(current!=='running')return;
            }
            await hold(250);
          }
        })().catch(error=>{if(!stop.aborted){operationalFailure=error;own.abort();}}).finally(()=>watching.delete(command.taskId)));
      }
      const sending=(async()=>{
        while(!stop.aborted){
          try{
            await post.flush(stop);
            if(stop.aborted)return;
            // Sleep against the oldest event instead of waiting on a second 50 ms polling tick.
            // A new enqueue wakes this wait (including an empty-to-nonempty or batch-full transition).
            const due=outbox.readyIn(),wake=changed.signal;
            if(due===0)continue;
            try{
              if(due===undefined)await once(wake,'abort',{signal:stop});
              else await pause(due,undefined,{signal:AbortSignal.any([stop,wake])});
            }catch{/* cancellation and new events both cause a fresh readiness check */}
          }
          catch{
            if(stop.aborted)return;
            try{outbox.ready();}catch{operationalFailure=bad();own.abort();return;}
            await hold(250);
          }
        }
      })().catch(error=>{operationalFailure=error;own.abort();});
      try{
        let faults=0;
        while(!stop.aborted&&faults<4){
          try{
            for await(const command of transport.stream(commandCursor,stop)){
              if(stop.aborted)break;
              if(command.seq!==commandCursor+1)throw bad();
              // A command is never invoked if its receipt cannot be queued.
              if(!outbox.canAccept()){operationalFailure=bad();own.abort();break;}
              try{
                const decision=await options.apply(Object.freeze({...command}),stop);
                if(!['accepted','refused'].includes(decision))throw bad();
                enqueue(decision,command.taskId);
                commandCursor=command.seq;faults=0;
                if(decision==='accepted'&&command.kind==='TASK_DISPATCH')watch(command);
              }catch(error){
                // A local handler may have applied the operation before failing. Never replay it blindly.
                operationalFailure=error;own.abort();break;
              }
            }
          }catch(error){
            if(stop.aborted)break;
            if(++faults>=4){operationalFailure=error;break;}
          }
          await hold(250);
        }
      }finally{own.abort();await Promise.all([sending,...watching.values()]);}
      if(operationalFailure)throw operationalFailure;
    },
  });
}
