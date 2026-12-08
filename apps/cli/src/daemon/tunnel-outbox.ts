import {deviceEventKinds} from '@rundo/protocol';
type Event=Readonly<{kind:(typeof deviceEventKinds)[number];taskId:string}>;
type WireEvent=Event&Readonly<{seq:number}>;
type Batch=readonly WireEvent[];
type Slot=Readonly<{event:WireEvent;born:number}>;
const taskKey=/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/;
const maxSlots=128,maxBatch=16,delayMs=50,maxOfflineMs=180_000;
const invalid=()=>Error('设备回执队列无法恢复');

export function tunnelOutbox(from=0,clock=()=>performance.now()){
  if(!Number.isSafeInteger(from)||from<0)throw invalid();
  let cursor=from,observed=0,sealed:Batch|undefined,expired=false;
  const waiting:Slot[]=[];
  function now(){
    const seen=clock();
    if(!Number.isFinite(seen)||seen<0)throw invalid();
    observed=Math.max(observed,seen);
    // Expiry invalidates the lease's local replay window; sequence numbers are not reused.
    if(waiting.length&&observed-waiting[0].born>=maxOfflineMs){
      waiting.length=0;sealed=undefined;expired=true;
    }
    return observed;
  }
  return Object.freeze({
    canAccept(){now();return !expired&&waiting.length<maxSlots&&cursor<Number.MAX_SAFE_INTEGER;},
    put(entry:Event){
      const born=now();
      if(expired||waiting.length>=maxSlots||cursor===Number.MAX_SAFE_INTEGER||
        !entry||!deviceEventKinds.includes(entry.kind)||typeof entry.taskId!=='string'||!taskKey.test(entry.taskId))throw invalid();
      const event=Object.freeze({seq:++cursor,kind:entry.kind,taskId:entry.taskId});
      waiting.push({event,born});
      return event.seq;
    },
    readyIn(){
      const at=now();
      if(expired)throw invalid();
      if(sealed||waiting.length>=maxBatch)return 0;
      return waiting.length?Math.max(0,Math.ceil(waiting[0].born+delayMs-at)):undefined;
    },
    ready(){
      const at=now();
      if(expired)throw invalid();
      if(sealed)return sealed;
      if(!waiting.length||(waiting.length<maxBatch&&at-waiting[0].born<delayMs))return undefined;
      // Previously attempted POSTs must be replayed byte-for-byte, even as later events arrive.
      return sealed=Object.freeze(waiting.slice(0,maxBatch).map(slot=>slot.event));
    },
    acknowledge(batch:Batch,acceptedThrough:number){
      now();
      if(expired||batch!==sealed||batch.at(-1)?.seq!==acceptedThrough)return false;
      waiting.splice(0,batch.length);sealed=undefined;
      return true;
    },
  });
}

export function tunnelBatchSender(outbox:ReturnType<typeof tunnelOutbox>,
  post:(events:Batch,signal?:AbortSignal)=>Promise<Readonly<{acceptedThrough:number}>>){
  let pending:Promise<boolean>|undefined;
  return Object.freeze({
    flush(signal?:AbortSignal){
      if(pending)return pending;
      const batch=outbox.ready();
      if(!batch||signal?.aborted)return Promise.resolve(false);
      return pending=Promise.resolve().then(()=>post(batch,signal)).then(ack=>{
        if(!outbox.acknowledge(batch,ack.acceptedThrough))throw invalid();
        return true;
      }).finally(()=>{pending=undefined;});
    },
  });
}
