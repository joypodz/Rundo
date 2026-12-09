/** Lossy hints only. The SQL ledger still owns approvals, claims, and recovery. */
export type WorkerWakeBus=Readonly<{
  publish():void;
  subscribe(wake:()=>void):()=>void;
  close():void;
}>;

export function memoryWorkerWakeBus():WorkerWakeBus{
  let closed=false;
  const listeners=new Set<()=>void>();
  return {
    publish(){
      if(closed)return;
      for(const wake of [...listeners])try{wake();}catch{/* A hint cannot change a committed receipt. */}
    },
    subscribe(wake){
      if(closed||listeners.size>=16)throw Error('任务唤醒订阅不可用');
      listeners.add(wake);
      return ()=>{listeners.delete(wake);};
    },
    close(){closed=true;listeners.clear();},
  };
}
