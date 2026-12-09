import {deviceEventKinds} from '@rundo/protocol';
type Event=Readonly<{kind:(typeof deviceEventKinds)[number];taskId:string}>;
type WireEvent=Event&Readonly<{seq:number}>;
type Batch=readonly WireEvent[];
type Slot=Readonly<{event:WireEvent;born:number}>;
export type OutboxCheckpoint=Readonly<{cursor:number;observed:number;waiting:readonly Slot[];sealedCount:number}>;
const taskKey=/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/;
const maxSlots=128,maxBatch=16,delayMs=50,maxOfflineMs=180_000;
const invalid=()=>Error('设备回执队列无法恢复');

export function tunnelOutbox(from=0,clock=()=>performance.now(),saved?:OutboxCheckpoint){
  if(!Number.isSafeInteger(from)||from<0)throw invalid();
  let cursor=from,observed=0,sealed:Batch|undefined,expired=false;
  const waiting:Slot[]=[];
  if(saved){
    const {waiting:items,sealedCount}=saved;
    if(!Number.isSafeInteger(saved.cursor)||saved.cursor<from||!Number.isFinite(saved.observed)||saved.observed<0||
      !Array.isArray(items)||items.length>maxSlots||!Number.isInteger(sealedCount)||sealedCount<0||
      sealedCount>Math.min(maxBatch,items.length)||saved.cursor-items.length<from)throw invalid();
    cursor=saved.cursor;observed=saved.observed;
    let previousBorn=0;
    for(const [i,slot] of items.entries()){
      if(!slot||!Number.isFinite(slot.born)||slot.born<0||slot.born>observed||
        slot.born<previousBorn||!slot.event||slot.event.seq!==cursor-items.length+i+1||
        !deviceEventKinds.includes(slot.event.kind)||typeof slot.event.taskId!=='string'||!taskKey.test(slot.event.taskId))throw invalid();
      previousBorn=slot.born;
      waiting.push({born:slot.born,event:Object.freeze({seq:slot.event.seq,kind:slot.event.kind,taskId:slot.event.taskId})});
    }
    if(sealedCount)sealed=Object.freeze(waiting.slice(0,sealedCount).map(slot=>slot.event));
  }
  function now(){
    const seen=clock();
    if(!Number.isFinite(seen)||seen<0)throw invalid();
    observed=Math.max(observed,seen);
    // Expiry invalidates the lease's local replay window; sequence numbers are not reused.
    const [first]=waiting;
    if(first&&observed-first.born>=maxOfflineMs){
      waiting.length=0;sealed=undefined;expired=true;
    }
    return observed;
  }
  return Object.freeze({
    checkpoint():OutboxCheckpoint{
      if(expired)throw invalid();
      return {cursor,observed,waiting:[...waiting],sealedCount:sealed?.length??0};
    },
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
      const [first]=waiting;
      return first?Math.max(0,Math.ceil(first.born+delayMs-at)):undefined;
    },
    ready(){
      const at=now();
      if(expired)throw invalid();
      if(sealed)return sealed;
      const [first]=waiting;
      if(!first||(waiting.length<maxBatch&&at-first.born<delayMs))return undefined;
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
  post:(events:Batch,signal?:AbortSignal)=>Promise<Readonly<{acceptedThrough:number}>>,onAcknowledged?:()=>void){
  let pending:Promise<boolean>|undefined;
  return Object.freeze({
    flush(signal?:AbortSignal){
      if(pending)return pending;
      const batch=outbox.ready();
      if(!batch||signal?.aborted)return Promise.resolve(false);
      return pending=Promise.resolve().then(()=>post(batch,signal)).then(ack=>{
        if(!outbox.acknowledge(batch,ack.acceptedThrough))throw invalid();
        onAcknowledged?.();
        return true;
      }).finally(()=>{pending=undefined;});
    },
  });
}
