type Write=()=>Promise<void>;

/** One runtime, one authenticated owner, bounded active handles. Ordering is
 * per run. An unconfirmed receipt fences further writes on that run and all
 * new admissions until operator recovery. A stop for a different handle must
 * still be able to persist its receipt. Nothing here can retry a write. */
export function localReceiptQueue(){
  const tails=new Map<string,Promise<void>>();
  const failed=new Set<string>();
  const spend=new Map<string,Promise<void>>();
  function enqueue(id:string,persist:Write,billing:boolean){
    const request=(tails.get(id)??Promise.resolve()).then(()=>{
      if(failed.has(id))throw Error('此前的运行记录未确认');
      return persist();
    });
    const tail=request.catch(()=>{failed.add(id);}).finally(()=>{
      if(tails.get(id)===tail)tails.delete(id);
      if(spend.get(id)===tail)spend.delete(id);
    });
    tails.set(id,tail);
    if(billing)spend.set(id,tail);
    return request;
  }
  return {
    get suspended(){return failed.size>0;},
    failed:(id:string)=>failed.has(id),
    append(id:string,persist:Write,billing=false){
      if(!failed.has(id))void enqueue(id,persist,billing);
    },
    commit:(id:string,persist:Write)=>enqueue(id,persist,false),
    // Never begin an admission check in front of a previously observed cost.
    async accounting(){await Promise.all(spend.values());},
    // The runtime stops the producers before awaiting the final drain.
    async drain(){await Promise.all(tails.values());},
  };
}
