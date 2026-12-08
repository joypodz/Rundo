import {once} from 'node:events';
import {setTimeout as pause} from 'node:timers/promises';
import {type tunnelClient,type TunnelCommand} from './sse-post-client.ts';
import {tunnelBatchSender,tunnelOutbox} from './tunnel-outbox.ts';

type Transport=ReturnType<typeof tunnelClient>;
type Decision='refused'|'accepted';
const bad=()=>Error('设备命令结果尚不确定，未自动重派');

export function tunnelRelay(transport:Transport,options:Readonly<{
  lastCommand:number;lastEvent:number;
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
                outbox.put({kind:decision,taskId:command.taskId});
                const notify=changed;changed=new AbortController();notify.abort();
                commandCursor=command.seq;faults=0;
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
      }finally{own.abort();await sending;}
      if(operationalFailure)throw operationalFailure;
    },
  });
}
