export type ProviderFailure=401|402|429|'timeout';
export type ProviderAvailability=
  | Readonly<{state:'ready'}>
  | Readonly<{state:'cooldown';retryAt:number}>
  | Readonly<{state:'offline';reason:401|402}>;

export const providerCooldownMs=60_000;

/** One breaker per authorized provider enrollment. Neither a failed reply nor a
 * timeout proves that its original execution stopped; this only gates new starts. */
export function createProviderBreaker(now:()=>number=Date.now){
  let retryAt=0,watermark=0,offline:401|402|undefined;
  function time(){
    // A wall clock correction must not undo recovery already observed by this process.
    watermark=Math.max(watermark,now());
    return watermark;
  }
  function availability():ProviderAvailability{
    if(offline)return {state:'offline',reason:offline};
    const current=time();
    return current<retryAt?{state:'cooldown',retryAt}:{state:'ready'};
  }
  function observeFailure(failure:ProviderFailure){
    if(offline)return;
    if(failure===401||failure===402){offline=failure;return;}
    if(failure===429||failure==='timeout')retryAt=time()+providerCooldownMs;
  }
  // Hard-offline is cleared only by replacing the authorized enrollment/driver,
  // never by an expired timer or a success received from concurrent in-flight work.
  return Object.freeze({availability,observeFailure});
}
