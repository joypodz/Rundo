export const ChildLeaseMs=300_000;
export const ChildLifetimeMs=1_800_000;
const recentMessageDelayMs=1_500;
const messageWindowMs=2_000;

function after(now:number,ms:number){
  if(!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(now+ms))throw Error('Invalid scheduling clock');
  return now+ms;
}
const optionalBound=(time:number|undefined)=>time??Infinity;

/** A trailing delay with a hard first-message deadline. Storage owns admission and replay. */
export function messageWindowDueAt(firstAt:number,now:number){
  if(firstAt>now)throw Error('Message clock moved backwards');
  return Math.min(after(firstAt,messageWindowMs),after(now,recentMessageDelayMs));
}

/** Child work must not live longer than its nearest parent's lease or hard deadline. */
export function childLeaseAtStart(now:number,parentExpiresAt?:number,parentDeadline?:number){
  const deadline=Math.min(after(now,ChildLifetimeMs),optionalBound(parentDeadline));
  return {expiresAt:Math.min(after(now,ChildLeaseMs),optionalBound(parentExpiresAt),deadline),deadline};
}

export function childLeaseAfterRenewal(now:number,hardDeadline:number,parentExpiresAt?:number){
  return Math.min(after(now,ChildLeaseMs),hardDeadline,optionalBound(parentExpiresAt));
}
