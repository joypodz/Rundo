import type {HandoffScope} from './handoff.ts';

/** What the owner would review BEFORE the primary starts. V1 supports only two enrolled
 * native executables: no prior output, artifacts, model migration or additional prompts. */
export type RateLimitFallbackIntentV1=Readonly<{
  v:1;tenant:string;owner:string;workspace:string;threadId:'direct';
  sourceTaskId:string;sourceApprovalId:string;sourceActionDigest:string;
  sourceAgentId:string;sourceRevision:string;targetAgentId:string;targetRevision:string;
  sourceModel:'agent-default';targetModel:'agent-default';access:'unrestricted';
  trigger:'sealed-429';maxAttempts:1;context:'none';instruction:string;expiresAt:number;
}>;
type Profile=Readonly<{scope:HandoffScope;driverId:string;agentId:string;revision:string;access:string;
  // null means the trusted adapter positively established Agent default; absence is NOT default.
  modelSelection:unknown}>;

/** Internal observations from an independently authenticated ledger/host, never a request
 * schema. "sealed-429" means an attributable negotiated fault joined to final + drained
 * process-exit receipts. A status code, text diagnostic, or caller label is not such proof. */
export type RateLimitFallbackFacts=Readonly<{
  consent:Readonly<{state:'unused'|'revoked'|'consumed';digest:string;approvedAt:number}>;
  source:Profile&Readonly<{origin:'web-direct-root';taskId:string;approvalId:string;actionDigest:string;
    approvalState:string;approvalExpiresAt:number;state:string;cancelPending:boolean;externalId:string}>;
  target:Profile;
  exit:Readonly<{kind:string;taskId:string;externalId:string;retirementId:string;scope:HandoffScope;
    revision:string;observedAt:number}>;
}>;

const keys=['v','tenant','owner','workspace','threadId','sourceTaskId','sourceApprovalId','sourceActionDigest',
  'sourceAgentId','sourceRevision','targetAgentId','targetRevision','sourceModel','targetModel','access','trigger',
  'maxAttempts','context','instruction','expiresAt'] as const satisfies readonly (keyof RateLimitFallbackIntentV1)[];
const id=/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/,profile=/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,
  uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,hash=/^[a-f0-9]{64}$/;
const valid=(pattern:RegExp,value:unknown)=>typeof value==='string'&&pattern.test(value);
const time=(n:number)=>Number.isSafeInteger(n)&&n>=0;
const bad=()=>Error('一次备用启动的预审内容无效');
const utf8=new TextEncoder();

export async function prepareRateLimitFallbackIntent(input:RateLimitFallbackIntentV1){
  // Copy a closed, flat data record before the asynchronous digest. No getters, coercion,
  // extension fields or client-controlled JSON serializer can add data to the envelope.
  if(!input||typeof input!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(input))||
    Reflect.ownKeys(input).length!==keys.length)throw bad();
  const pairs=keys.map(k=>{
    const p=Object.getOwnPropertyDescriptor(input,k);
    if(!p?.enumerable||!('value' in p))throw bad();
    return [k,p.value] as const;
  });
  const i=Object.freeze(Object.fromEntries(pairs)) as RateLimitFallbackIntentV1;
  if(i.v!==1||![i.tenant,i.owner].every(x=>valid(id,x))||!valid(profile,i.workspace)||i.threadId!=='direct'||
    ![i.sourceTaskId,i.sourceApprovalId].every(x=>valid(uuid,x))||i.sourceTaskId===i.sourceApprovalId||
    ![i.sourceActionDigest,i.sourceRevision,i.targetRevision].every(x=>valid(hash,x))||
    ![i.sourceAgentId,i.targetAgentId].every(x=>valid(profile,x))||i.sourceAgentId===i.targetAgentId||i.sourceRevision===i.targetRevision||
    i.sourceModel!=='agent-default'||i.targetModel!=='agent-default'||i.access!=='unrestricted'||
    i.trigger!=='sealed-429'||i.maxAttempts!==1||i.context!=='none'||!time(i.expiresAt)||i.expiresAt===0||
    typeof i.instruction!=='string'||!i.instruction||i.instruction.length>3000||i.instruction!==i.instruction.trim()||
    !i.instruction.isWellFormed()||/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(i.instruction)||
    utf8.encode(i.instruction).length>3000)throw bad();
  // Fixed order and domain, independent of DB JSON key order. No normalization of reviewed bytes.
  const bytes=await crypto.subtle.digest('SHA-256',utf8.encode(JSON.stringify(['rundo/web-fallback-intent/v1',...keys.map(k=>i[k])])));
  const digest=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
  const scoped=(s:HandoffScope|undefined)=>s?.tenant===i.tenant&&s.owner===i.owner&&s.workspace===i.workspace&&s.threadId===i.threadId;
  // This comparison consumes nothing; a DB must lock/re-read current observations and CAS
  // unused -> one named successor atomically. The ordinary per-attempt launch fence remains.
  function matches(f:RateLimitFallbackFacts|undefined,now:number){
    if(!f?.source||!f.target||!f.exit||!f.consent||!time(now)||now>=i.expiresAt)return false;
    const {source:s,target:t,consent:c,exit:e}=f;
    return c.state==='unused'&&c.digest===digest&&time(c.approvedAt)&&time(e.observedAt)&&
      c.approvedAt<=e.observedAt&&e.observedAt<=now&&s.origin==='web-direct-root'&&
      scoped(s.scope)&&scoped(t.scope)&&scoped(e.scope)&&s.taskId===i.sourceTaskId&&s.approvalId===i.sourceApprovalId&&
      s.actionDigest===i.sourceActionDigest&&s.approvalState==='approved'&&time(s.approvalExpiresAt)&&i.expiresAt<=s.approvalExpiresAt&&
      s.driverId==='local-acp'&&t.driverId==='local-acp-handoff'&&s.agentId===i.sourceAgentId&&t.agentId===i.targetAgentId&&
      s.revision===i.sourceRevision&&t.revision===i.targetRevision&&s.access===i.access&&t.access===i.access&&
      s.modelSelection===null&&t.modelSelection===null&&s.state==='failed'&&s.cancelPending===false&&
      e.kind==='sealed-429'&&e.taskId===s.taskId&&valid(id,s.externalId)&&e.externalId===s.externalId&&
      e.revision===s.revision&&valid(uuid,e.retirementId);
  }
  return Object.freeze({intent:i,digest,matches});
}
