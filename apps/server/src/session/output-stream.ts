import {outputRetention} from '@rundo/protocol/execution';

type Chunk=Readonly<{seq:number;messageId:string;text:string}>;
const terminal=['succeeded','failed','cancelled'];
const encoder=new TextEncoder();
type Subscribe=(notify:()=>void)=>()=>void;

/** Created once per runtime. No payload, replay, global fan-out or durable
 * state. A hint can only expedite the next authenticated read of this task. */
export function createOutputHints(){
  const subscribers=new Map<string,Set<()=>void>>();
  function publish(id:string){for(const notify of subscribers.get(id)??[])notify();}
  return {
    forTask(id:string):Subscribe{
      return notify=>{
        const active=subscribers.get(id)??new Set<()=>void>();
        subscribers.set(id,active);active.add(notify);
        return ()=>{
          if(active.delete(notify)&&!active.size)subscribers.delete(id);
        };
      };
    },
    publish,
    // Wake the count-only inbox when the live request opens or resolves.
    // The original handler alone decides the exact permission.
    observeReview<T>(review:(input:T,signal:AbortSignal)=>Promise<boolean>){
      return (input:T,signal:AbortSignal)=>{
        const result=review(input,signal);
        publish('origins');
        return result.finally(()=>publish('origins'));
      };
    },
  };
}

/** Subscribe before reading so a commit between the first cursor check and
 * the wait cannot be lost. One bounded wait for all earlier inline turns.
 * Signals contain no data. Even a missed signal ends with a fresh read. */
export async function waitForChatTail<T>(hints:ReturnType<typeof createOutputHints>,ids:readonly string[],
  signal:AbortSignal,read:()=>Promise<T>,unchanged:(page:T)=>boolean,timeout=1500){
  const wake=Promise.withResolvers<void>();
  const notify=()=>wake.resolve();
  const release=ids.map(id=>hints.forTask(id)(notify));
  let timer:ReturnType<typeof setTimeout>|undefined;
  signal.addEventListener('abort',notify,{once:true});
  try{
    signal.throwIfAborted();
    const first=await read();
    signal.throwIfAborted();
    if(!unchanged(first))return first;
    timer=setTimeout(notify,timeout);
    await wake.promise;
    signal.throwIfAborted();
    return await read();
  }finally{
    clearTimeout(timer);
    signal.removeEventListener('abort',notify);
    for(const off of release)off();
  }
}

/** Bound subscriber lifetime and backpressure. Caller supplies only owner-filtered output and state. */
export function streamRuntimeOutput(startAfter:number,signal:AbortSignal,read:(after:number)=>Promise<
  Readonly<{state:string;chunks:readonly Chunk[];preview?:string}>|undefined>,release:()=>void,subscribe?:Subscribe){
  const stop=new AbortController(),deadline=AbortSignal.timeout(15_000);
  const bound=AbortSignal.any([signal,stop.signal,deadline]);
  let finished=false,changed=false,wake:(()=>void)|undefined;
  const off=subscribe?.(()=>{changed=true;wake?.();});
  const done=()=>{if(!finished){finished=true;off?.();release();}};
  const pause=(ms:number)=>new Promise<void>(resolve=>{
    const timer=setTimeout(resume,ms);
    function resume(){
      clearTimeout(timer);wake=undefined;
      bound.removeEventListener('abort',resume);resolve();
    }
    wake=resume;
    bound.addEventListener('abort',resume,{once:true});
  });
  return new ReadableStream<Uint8Array>({
    start(output){
      void (async()=>{
        let after=startAfter,idle=0,previous='';
        try{
          while(!bound.aborted){
            if((output.desiredSize??0)>0){
              changed=false;
              const frame=await read(after);
              if(!frame||bound.aborted)break;
              // JSON keeps newlines inside the original message rather than the SSE framing.
              const chunks=frame.chunks.filter(item=>item.seq>after);
              if(chunks.length){
                previous='';
                after=chunks[chunks.length-1]!.seq;
                output.enqueue(encoder.encode('id: '+after+'\nevent: output\ndata: '+JSON.stringify(chunks)+'\n\n'));
              }else if(frame.state==='running'&&frame.preview&&frame.preview!==previous&&
                after>0&&after<outputRetention.maxFrames&&Buffer.byteLength(frame.preview)<=1024&&
                frame.preview.isWellFormed()&&!frame.preview.includes('\0')){
                // No event ID. A preview replaces only the unsealed suffix and
                // is never a resume position, even on a clean disconnect.
                previous=frame.preview;
                output.enqueue(encoder.encode('event: preview\ndata: '+JSON.stringify({after,text:previous})+'\n\n'));
              }
              if(terminal.includes(frame.state)&&frame.chunks.length<outputRetention.pageSize)break;
              idle=chunks.length?0:Math.min(3,idle+1);
              // A notification may arrive during the async read. Coalesce
              // bursts and never enqueue ahead of the consumer's capacity.
              if(changed&&(output.desiredSize??0)>0)continue;
            }
            // Recheck on timeout for missed hints and remote producers.
            await pause(subscribe?Math.min(300,50*2**idle):50);
          }
        }catch{/* An interrupted subscriber may resume from its last rendered sequence. */}
        finally{
          done();
          try{output.close();}catch{/* The consumer may already have cancelled. */}
        }
      })();
    },
    cancel(){stop.abort();done();},
  });
}
