/** A busy recovery lane must still leave room for expired approvals and new work.
 * A single-slot probe keeps recovery priority. Each input is independently ordered. */
export function scheduleBatch<T>(limit:number,live:readonly T[],expired:readonly T[],ready:readonly T[]):T[]{
  if(!Number.isSafeInteger(limit)||limit<1||limit>64)throw Error('无效的批次大小');
  const startRoom=limit>=3&&ready.length?1:0;
  const expireRoom=limit>=2&&expired.length?1:0;
  const polls=live.slice(0,limit-expireRoom-startRoom);
  const cleanup=expired.slice(0,limit-polls.length-startRoom);
  return [...polls,...cleanup,...ready.slice(0,limit-polls.length-cleanup.length)];
}

/** Both the local driver and the dispatcher keep this ceiling. A dedicated
 * worktree may reduce the driver's limit to one. */
export const maxLocalRuns=8;

/** A healthy local writer publishes its own durable final receipt. Polling
 * that same handle can only confirm "running". Keep polling lost handles,
 * stops, pending insertions and any run with a final receipt to project. */
export function waitingForLocalReceipt(task:Readonly<{
  state:string;cancelPending:number;externalId:string|null;hasFinal:number;
}>|undefined,handles:readonly string[]){
  return task?.state==='running'&&task.cancelPending===0&&task.hasFinal===0&&
    !!task.externalId&&handles.includes(task.externalId);
}
type PendingStart={reserved:()=>void;finished:Promise<void>};

/** Reserve in order, then allow independent peer handshakes to overlap.
 * Always join pending receipts on shutdown. A notification is only a capacity
 * signal. No other start, retry, or approval can be inferred from it. */
export function localStartReservations(){
  const pending=new Map<string,PendingStart>();
  let closed=false;
  const available=()=>!closed&&pending.size<maxLocalRuns;
  return {
    available,
    has:(key:string)=>pending.has(key),
    reserved(key:string){pending.get(key)?.reserved();},
    async run(key:string,tick:()=>Promise<unknown>,onFault:()=>void){
      if(!available()||pending.has(key))return;
      const gate=Promise.withResolvers<void>();
      const finished=Promise.resolve().then(tick).then(()=>{},()=>{
        try{onFault();}catch{/* A diagnostic failure cannot change an attempt. */}
      }).finally(()=>{
        pending.delete(key);
        gate.resolve();
      });
      pending.set(key,{reserved:gate.resolve,finished});
      await gate.promise;
    },
    async drain(){
      closed=true;
      await Promise.all(Array.from(pending.values(),item=>item.finished));
    }
  };
}
