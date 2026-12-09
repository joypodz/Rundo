import {setTimeout as sleep} from 'node:timers/promises';

type Chunk=Readonly<{seq:number;messageId:string;text:string}>;
const terminal=['succeeded','failed','cancelled'];
const encoder=new TextEncoder();
const pauseMs=50;

/** Bound subscriber lifetime and backpressure. Caller supplies only owner-filtered output and state. */
export function streamRuntimeOutput(startAfter:number,signal:AbortSignal,read:(after:number)=>Promise<
  Readonly<{state:string;chunks:readonly Chunk[]}>|undefined>,release:()=>void){
  const stop=new AbortController(),deadline=AbortSignal.timeout(15_000);
  const bound=AbortSignal.any([signal,stop.signal,deadline]);
  let finished=false;
  const done=()=>{if(!finished){finished=true;release();}};
  return new ReadableStream<Uint8Array>({
    start(output){
      void (async()=>{
        let after=startAfter;
        try{
          while(!bound.aborted){
            if((output.desiredSize??0)>0){
              const frame=await read(after);
              if(!frame||bound.aborted)break;
              // JSON keeps newlines inside the original message rather than the SSE framing.
              const chunks=frame.chunks.filter(item=>item.seq>after);
              if(chunks.length){
                after=chunks[chunks.length-1]!.seq;
                output.enqueue(encoder.encode('id: '+after+'\nevent: output\ndata: '+JSON.stringify(chunks)+'\n\n'));
              }
              if(terminal.includes(frame.state)&&frame.chunks.length<32)break;
            }
            await sleep(pauseMs,undefined,{signal:bound});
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
