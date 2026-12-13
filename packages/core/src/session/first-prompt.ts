/** The durable admission point is immediately before the first prompt. The database
 * serializes this decision with stop, expiry, budget and competing claims. */
export type LocalRegistration=Readonly<{
  tenant:string;actor:string;workspace:string;configurationRevision:string;
}>;
export function matchesRegistration(expected:LocalRegistration,actual:LocalRegistration|undefined){
  return !!actual&&expected.tenant===actual.tenant&&expected.actor===actual.actor&&
    expected.workspace===actual.workspace&&expected.configurationRevision===actual.configurationRevision;
}
/** Eligibility to *try* closing an unattached attempt. The repository must
 * still atomically verify the exact approval, registration and unspent permit. */
export function mayCloseUnsentStart(event:'start-error'|'probe',cancelled:boolean,expiresAt:number,now:number){
  return event==='start-error'||cancelled||
    (Number.isSafeInteger(now)&&Number.isSafeInteger(expiresAt)&&expiresAt>0&&now>=expiresAt);
}
type PromptFacts=Readonly<{
  expected:LocalRegistration;actual:LocalRegistration;state:string;cancelled:boolean;attached:boolean;
  parentLive:boolean;approved:boolean;approvalMatches:boolean;promptSpent:boolean;
  ready:boolean;expiresAt:number;now:number;
}>;
export function permitsFirstPrompt(f:PromptFacts){
  return matchesRegistration(f.expected,f.actual)&&f.state==='submitting'&&!f.cancelled&&!f.attached&&
    f.parentLive&&f.approved&&f.approvalMatches&&!f.promptSpent&&f.ready&&Number.isSafeInteger(f.now)&&
    Number.isSafeInteger(f.expiresAt)&&f.now>=0&&f.now<f.expiresAt;
}
