import {setTimeout as delay} from 'node:timers/promises';
import type {TaskWake} from '../bus/redis-task-wake.ts';
import type {Principal} from '@rundo/protocol';

type Result<T>=T|Promise<T>;
type TaskEvents={
  ownsTask(who:Principal,id:string):Result<boolean>;
  taskState(who:Principal,id:string):Result<string|undefined>;
  trace(who:Principal,id:string,after:number):Result<Array<{seq:number;kind:string;state:string}>>;
};

const terminal=new Set(['succeeded','failed','cancelled']);
const encode=new TextEncoder();
const pace={normal:160,live:50,batch:400} as const;
type Cadence=keyof typeof pace;
export type EventClock={now:()=>number;wait:(duration:number,signal:AbortSignal)=>Promise<void>};
const liveClock:EventClock={now:()=>performance.now(),wait:(duration,signal)=>delay(duration,undefined,{signal})};
export function parseEventCadence(value:string|undefined):Cadence|undefined{
  if(value===undefined)return 'normal';
  return Object.hasOwn(pace,value)?value as Cadence:undefined;
}
export const parseEventCursor=(value:string)=>/^(0|[1-9][0-9]{0,15})$/.test(value)&&Number.isSafeInteger(Number(value))
  ?Number(value):undefined;

export function makeTaskEvents(ledger:TaskEvents,windowMs=10_000,clock=liveClock,wake?:Pick<TaskWake,'stamp'|'wait'>){
  let total=0;
  const held=new Map<string,number>();
  return async(who:Principal,id:string,after:number,signal:AbortSignal,cadence:Cadence='normal',scope?:()=>Result<boolean>)=>{
    const key=JSON.stringify([who.tenant,who.actor]);
    if(total>=16||(held.get(key)??0)>=2)return {kind:'busy' as const};
    // Bound stalled asynchronous ownership checks as well as active streams.
    total++;held.set(key,(held.get(key)??0)+1);
    const release=()=>{
      const remain=held.get(key)!-1;
      if(remain)held.set(key,remain);else held.delete(key);
      total--;
    };
    try{if(!await (scope?scope():ledger.ownsTask(who,id))){release();return {kind:'missing' as const};}}
    catch(error){release();throw error;}
    const local=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined;
    let controller:ReadableStreamDefaultController<Uint8Array>;
    let stopped=false,cursor=after,nextPoll=0;
    const close=(consumerCancelled=false)=>{
      if(stopped)return;
      stopped=true;
      local.abort();
      if(timer)clearTimeout(timer);
      signal.removeEventListener('abort',onAbort);
      release();
      if(!consumerCancelled)controller.close();
    };
    const onAbort=()=>close();
    const body=new ReadableStream<Uint8Array>({
      start(ctrl){
        controller=ctrl;
        if(signal.aborted){close();return;}
        signal.addEventListener('abort',onAbort,{once:true});
        timer=setTimeout(close,windowMs);
      },
      async pull(ctrl){
        try{
          let idleStamp:number|undefined;
          while(!stopped){
            // Limit both empty polling and back-to-back replay pages. A new cursor
            // can reconnect without losing any durable event at a window boundary.
            const remaining=nextPoll-clock.now();
            if(remaining>0)await clock.wait(Math.ceil(remaining),local.signal);
            if(stopped)return;
            if(wake&&idleStamp!==undefined){
              // Hints only shorten idle waits. The rate floor and durable cursor are unchanged.
              await wake.wait(idleStamp,pace[cadence]*3,local.signal);
              if(stopped)return;
            }
            const beforeRead=wake?.stamp();
            nextPoll=clock.now()+pace[cadence];
            let rows=(await ledger.trace(who,id,cursor)).slice(0,30);
            const state=await ledger.taskState(who,id);
            if(stopped)return;
            if(!state){close();return;}
            // The async store can commit a terminal transition between reads. Drain its trace before closing.
            if(!rows.length&&terminal.has(state))rows=(await ledger.trace(who,id,cursor)).slice(0,30);
            if(stopped)return;
            if(rows.length){
              cursor=rows.at(-1)!.seq;
              // Only the metadata projection is streamed. The durable sequence is the resume cursor.
              const frames=rows.map(row=>'id: '+row.seq+'\nevent: task\ndata: '+JSON.stringify(row)+'\n\n').join('');
              ctrl.enqueue(encode.encode(frames));
              return;
            }
            idleStamp=beforeRead;
            if(terminal.has(state)){
              ctrl.enqueue(encode.encode('event: terminal\ndata: '+JSON.stringify({state})+'\n\n'));
              close();return;
            }
          }
        }catch{
          // Connection loss or storage failure ends the response; clients can reconnect from the last ID.
          if(!stopped)close();
        }
      },
      cancel(){close(true);},
    });
    return {kind:'stream' as const,body};
  };
}
