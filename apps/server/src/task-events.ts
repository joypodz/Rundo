import {setTimeout as delay} from 'node:timers/promises';
import type {Principal} from '@rundo/protocol';

type Result<T>=T|Promise<T>;
type TaskEvents={
  ownsTask(who:Principal,id:string):Result<boolean>;
  taskState(who:Principal,id:string):Result<string|undefined>;
  trace(who:Principal,id:string,after:number):Result<Array<{seq:number;kind:string;state:string}>>;
};

const terminal=new Set(['succeeded','failed','cancelled']);
const encode=new TextEncoder();
export const parseEventCursor=(value:string)=>/^(0|[1-9][0-9]{0,15})$/.test(value)&&Number.isSafeInteger(Number(value))
  ?Number(value):undefined;

export function makeTaskEvents(ledger:TaskEvents,windowMs=10_000){
  let total=0;
  const held=new Map<string,number>();
  return async(who:Principal,id:string,after:number,signal:AbortSignal)=>{
    if(!await ledger.ownsTask(who,id))return {kind:'missing' as const};
    const key=JSON.stringify([who.tenant,who.actor]);
    if(total>=16||(held.get(key)??0)>=2)return {kind:'busy' as const};
    total++;held.set(key,(held.get(key)??0)+1);
    const local=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined;
    let controller:ReadableStreamDefaultController<Uint8Array>;
    let stopped=false,cursor=after;
    const close=(consumerCancelled=false)=>{
      if(stopped)return;
      stopped=true;
      local.abort();
      if(timer)clearTimeout(timer);
      signal.removeEventListener('abort',onAbort);
      const remain=held.get(key)!-1;
      if(remain)held.set(key,remain);else held.delete(key);
      total--;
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
          while(!stopped){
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
            if(terminal.has(state)){
              ctrl.enqueue(encode.encode('event: terminal\ndata: '+JSON.stringify({state})+'\n\n'));
              close();return;
            }
            await delay(160,undefined,{signal:local.signal});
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
