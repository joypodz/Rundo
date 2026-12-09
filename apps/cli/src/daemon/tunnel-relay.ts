import {once} from 'node:events';
import {setTimeout as pause} from 'node:timers/promises';
import {TunnelAuthorizationError,type tunnelClient,type TunnelCommand} from './sse-post-client.ts';
import type {RelayJournal,WatchCheckpoint} from './tunnel-journal.ts';
import {tunnelBatchSender,tunnelOutbox} from './tunnel-outbox.ts';

type Transport=Pick<ReturnType<typeof tunnelClient>,'stream'|'post'>;
type Decision='refused'|'accepted';
type Observation='running'|'succeeded'|'failed'|'cancelled';
type ReadObservation=()=>Promise<Observation|undefined>;
const watches=(kind:TunnelCommand['kind'])=>kind==='TASK_DISPATCH'||kind==='TASK_OBSERVE';
const bad=()=>Error('设备命令结果尚不确定，未自动重派');

export function tunnelRelay(transport:Transport,options:Readonly<{
  lastCommand:number;lastEvent:number;journal?:RelayJournal;
  observe?(command:Readonly<TunnelCommand>):ReadObservation|undefined;
  apply(command:Readonly<TunnelCommand>,stop:AbortSignal):Promise<Decision>;
}>){
  if(!Number.isSafeInteger(options.lastCommand)||options.lastCommand<0)throw bad();
  const saved=options.journal?.previous;
  if(saved&&(saved.commandInFlight!==false||!Number.isSafeInteger(saved.lastCommand)||
    saved.lastCommand<options.lastCommand||!saved.outbox||!Array.isArray(saved.watching)||saved.watching.length>32))throw bad();
  const outbox=tunnelOutbox(options.lastEvent,options.journal?Date.now:undefined,saved?.outbox);
  let commandCursor=saved?.lastCommand??options.lastCommand,used=false,commandInFlight=false;
  const watchStates=new Map<string,WatchCheckpoint>();
  for(const item of saved?.watching??[]){
    if(!item||typeof item.running!=='boolean'||!Number.isSafeInteger(item.until)||item.until<0||
      !item.command||!watches(item.command.kind)||!Number.isSafeInteger(item.command.seq)||
      item.command.seq<1||item.command.seq>commandCursor||watchStates.has(item.command.taskId)||
      !options.observe?.(item.command))throw bad();
    if(item.until>Date.now())watchStates.set(item.command.taskId,item);
  }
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
      const persist=()=>{
        if(!options.journal)return;
        try{options.journal.save({lastCommand:commandCursor,commandInFlight,outbox:outbox.checkpoint(),watching:[...watchStates.values()]});}
        catch(error){operationalFailure=error;own.abort();throw error;}
      };
      const post=tunnelBatchSender(outbox,(events,signal)=>{
        // Record the exact sealed slice before the network can commit it.
        persist();return transport.post(events,signal);
      },persist);
      const wakeSender=()=>{const notify=changed;changed=new AbortController();notify.abort();};
      // At most one bounded read-only watcher per accepted binding; it never creates cloud commands.
      const watching=new Map<string,Promise<void>>();
      function watch(command:TunnelCommand){
        if(watching.has(command.taskId)||watching.size>=32)return;
        const read=options.observe?.(command),checkpoint=watchStates.get(command.taskId);
        if(!read||!checkpoint)return;
        const until=performance.now()+Math.min(180_000,Math.max(0,checkpoint.until-Date.now()));
        watching.set(command.taskId,(async()=>{
          while(!stop.aborted&&performance.now()<until){
            let current:Observation|undefined;
            try{current=await read();}catch{/* A failed read is not a terminal result. */}
            if(stop.aborted)return;
            const previous=watchStates.get(command.taskId);
            if(current&&previous&&!(current==='running'&&previous.running)){
              if(!outbox.canAccept())return;
              outbox.put({kind:current,taskId:command.taskId});
              if(current==='running')watchStates.set(command.taskId,{...previous,running:true});
              else watchStates.delete(command.taskId);
              // Recording the observation and its next sequence is one journal update.
              persist();wakeSender();
              if(current!=='running')return;
            }
            await hold(250);
          }
          if(!stop.aborted){watchStates.delete(command.taskId);persist();}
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
          catch(error){
            if(stop.aborted)return;
            // A refused lease is not a lost ACK. Keep the sealed batch scoped to the old lease.
            if(error instanceof TunnelAuthorizationError){operationalFailure=error;own.abort();return;}
            try{outbox.ready();}catch{operationalFailure=bad();own.abort();return;}
            await hold(250);
          }
        }
      })().catch(error=>{operationalFailure=error;own.abort();});
      try{
        for(const {command} of watchStates.values())watch(command);
        let faults=0;
        while(!stop.aborted&&faults<4){
          try{
            for await(const command of transport.stream(commandCursor,stop)){
              if(stop.aborted)break;
              if(command.seq!==commandCursor+1)throw bad();
              // A command is never invoked if its receipt cannot be queued.
              if(!outbox.canAccept()){operationalFailure=bad();own.abort();break;}
              try{
                const scoped=Object.freeze({...command});
                // A read-only observation never reaches the local start/cancel handler or in-flight action fence.
                const observeOnly=command.kind==='TASK_OBSERVE';
                let decision:Decision;
                if(observeOnly){
                  decision=!watchStates.has(command.taskId)&&watchStates.size<32&&options.observe?.(scoped)?'accepted':'refused';
                }else{
                  commandInFlight=true;persist();
                  decision=await options.apply(scoped,stop);
                }
                if(!['accepted','refused'].includes(decision))throw bad();
                outbox.put({kind:decision,taskId:command.taskId});
                commandCursor=command.seq;commandInFlight=false;faults=0;
                if(decision==='accepted'&&watches(command.kind)&&!watchStates.has(command.taskId)&&
                  watchStates.size<32&&options.observe?.(command))
                  watchStates.set(command.taskId,{command:Object.freeze({...command}),running:false,until:Date.now()+180_000});
                // The cursor, exact receipt, and any observation registration become durable together.
                persist();wakeSender();
                if(decision==='accepted'&&watches(command.kind))watch(command);
              }catch(error){
                // A local handler may have applied the operation before failing. Never replay it blindly.
                operationalFailure=error;own.abort();break;
              }
            }
          }catch(error){
            if(stop.aborted)break;
            if(error instanceof TunnelAuthorizationError||++faults>=4){operationalFailure=error;break;}
          }
          await hold(250);
        }
      }finally{own.abort();await Promise.all([sending,...watching.values()]);}
      if(operationalFailure)throw operationalFailure;
    },
  });
}
