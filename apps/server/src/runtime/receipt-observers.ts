/** Only notifications of committed facts. Do not use with authorization,
 * persistence, output filtering, reconciliation, or any pre-commit action. */
export function notifyCommitted<Args extends unknown[]>(observer:((...args:Args)=>unknown)|undefined,...args:Args){
  if(!observer)return;
  try{
    const result=observer(...args);
    if(result)void Promise.resolve(result).catch(()=>{});
  }catch{/* An observer cannot revoke a database receipt or cause a replay. */}
}
