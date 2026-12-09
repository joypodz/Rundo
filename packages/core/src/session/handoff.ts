export type HandoffScope=Readonly<{tenant:string;owner:string;threadId:string;workspace:string}>;
export type HandoffArtifact=Readonly<{id:string;sha256:string}>;
export type HandoffReason='manual'|'complexity'|'repeated-failure'|'provider-unavailable';
export type HandoffAccess='read'|'approved-writes'|'unrestricted';

export type HandoffSource=Readonly<{
  scope:HandoffScope;sessionId:string;agentId:string;configurationRevision:string;attemptId:string;revision:number;access:HandoffAccess;
  // The ledger supplies a reviewed/public summary, never raw provider trace or tool inputs.
  publicSummary:string;artifacts:readonly HandoffArtifact[];
}>;
export type HandoffTarget=Readonly<{
  scope:HandoffScope;agentId:string;configurationRevision:string;access:HandoffAccess;
}>;
export type HandoffRequest=Readonly<{
  requestId:string;reason:HandoffReason;source:HandoffSource;target:HandoffTarget;nextInstruction:string;
}>;

export type HandoffPlan=Readonly<{
  requestId:string;digest:string;reason:HandoffReason;scope:HandoffScope;fromSessionId:string;
  fromAttemptId:string;sourceRevision:number;fromAgentId:string;sourceConfigurationRevision:string;targetAgentId:string;targetConfigurationRevision:string;
  effectiveAccess:HandoffAccess;nextInstruction:string;previousSummary:string;artifacts:readonly HandoffArtifact[];
}>;
export type HandoffRetirement=Readonly<{
  scope:HandoffScope;sessionId:string;attemptId:string;receiptId:string;
  // Control-plane evidence of exit plus known background drain, not a cancellation ACK or idle frame.
  state:'confirmed-stopped';backgroundClear:true;
}>;
export type HandoffReceipt=Readonly<{digest:string;threadId:string;successorId:string}>;
export type HandoffResult=
  | Readonly<{state:'queued';receipt:HandoffReceipt;replayed:boolean}>
  | Readonly<{state:'blocked';reason:'unauthorized'|'source-not-reserved'|'retirement-unconfirmed'|'enqueue-unconfirmed'}>;

export type HandoffPort=Readonly<{
  // Recheck the caller, source revision, target enrollment, scope and reviewed digest.
  authorize(plan:HandoffPlan):Promise<boolean>;
  // A durable, source-attempt-unique compare-and-set, not a TTL lease, before any external
  // effect. When retirement is already recorded and read-only, the adapter may CAS atomically
  // with enqueue instead. An uncertain receipt is never permission to start a second writer.
  reserve(plan:HandoffPlan):Promise<
    | Readonly<{kind:'acquired';fence:string}>
    | Readonly<{kind:'replayed';receipt:HandoffReceipt}>
    | Readonly<{kind:'blocked'}>
  >;
  retire(plan:HandoffPlan,fence:string):Promise<HandoffRetirement|undefined>;
  // One transaction: recheck authority/enrollment, fence and retirement proof; create the successor
  // in the same thread/workspace and add one public timeline marker. Do not spawn inside this callback.
  enqueue(plan:HandoffPlan,fence:string,retirement:HandoffRetirement):Promise<HandoffReceipt|undefined>;
}>;

const safeId=/^[A-Za-z0-9][A-Za-z0-9:_.-]{0,127}$/;
const isId=(value:unknown):value is string=>typeof value==='string'&&safeId.test(value);
const digestPattern=/^[a-f0-9]{64}$/;
const control=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const accessOrder=['read','approved-writes','unrestricted'] as const;
const reasons=['manual','complexity','repeated-failure','provider-unavailable'] as const;
export const maxHandoffSummaryBytes=1200;
const utf8=new TextEncoder();

function scopeIsValid(scope:HandoffScope){
  return Boolean(scope&&[scope.tenant,scope.owner,scope.threadId,scope.workspace].every(isId));
}
function sameScope(a:HandoffScope,b:HandoffScope){
  return Boolean(a&&b&&a.tenant===b.tenant&&a.owner===b.owner&&a.threadId===b.threadId&&a.workspace===b.workspace);
}
function summarized(text:string){
  // A UTF-8 budget, not a tokenizer estimate. Don't split a code point at the boundary.
  let output='',bytes=0;
  for(const char of text){
    if(control.test(char))continue;
    bytes+=utf8.encode(char).length;
    if(bytes>maxHandoffSummaryBytes)break;
    output+=char;
  }
  return output.trim();
}

export async function prepareSessionHandoff(request:HandoffRequest):Promise<HandoffPlan>{
  const {source,target,requestId,reason}=request;
  if(typeof request.nextInstruction!=='string'||typeof source.publicSummary!=='string'||!Array.isArray(source.artifacts))
    throw Error('会话交接范围或参数无效');
  const nextInstruction=request.nextInstruction.trim();
  const sourceAccess=accessOrder.indexOf(source.access),targetAccess=accessOrder.indexOf(target.access);
  if(!scopeIsValid(source.scope)||!sameScope(source.scope,target.scope)||
    ![requestId,source.sessionId,source.agentId,source.configurationRevision,source.attemptId,target.agentId,target.configurationRevision].every(isId)||
    source.agentId===target.agentId&&(source.configurationRevision===target.configurationRevision||
      reason!=='complexity'&&reason!=='repeated-failure')||
    sourceAccess<0||targetAccess<0||!reasons.includes(reason)||
    !Number.isSafeInteger(source.revision)||source.revision<0||
    !nextInstruction||utf8.encode(nextInstruction).length>3000||control.test(nextInstruction)||
    source.artifacts.length>12||new Set(source.artifacts.map(item=>item.id)).size!==source.artifacts.length||
    source.artifacts.some(item=>!isId(item.id)||typeof item.sha256!=='string'||!digestPattern.test(item.sha256)))
    throw Error('会话交接范围或参数无效');
  const scope=Object.freeze({tenant:source.scope.tenant,owner:source.scope.owner,
    threadId:source.scope.threadId,workspace:source.scope.workspace});
  const artifacts=Object.freeze(source.artifacts.map(({id,sha256})=>Object.freeze({id,sha256})));
  const plan={requestId,reason,scope,fromSessionId:source.sessionId,fromAttemptId:source.attemptId,sourceRevision:source.revision,
    fromAgentId:source.agentId,sourceConfigurationRevision:source.configurationRevision,targetAgentId:target.agentId,targetConfigurationRevision:target.configurationRevision,
    effectiveAccess:accessOrder[Math.min(sourceAccess,targetAccess)]!,nextInstruction,
    previousSummary:summarized(source.publicSummary),artifacts};
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',utf8.encode(JSON.stringify(plan))));
  const digest=Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
  return Object.freeze({...plan,digest});
}

async function checked<T>(operation:()=>Promise<T>){
  try{return await operation();}catch{return undefined;}
}

function matchingReceipt(plan:HandoffPlan,receipt:HandoffReceipt|undefined){
  return receipt&&receipt.digest===plan.digest&&receipt.threadId===plan.scope.threadId&&
    isId(receipt.successorId)&&receipt.successorId!==plan.fromSessionId?
    Object.freeze({digest:receipt.digest,threadId:receipt.threadId,successorId:receipt.successorId}):undefined;
}

/** Shared entry for manual handoff, escalation, and failover. Side effects stay behind the trusted port. */
export async function handoffSession(request:HandoffRequest,port:HandoffPort):Promise<HandoffResult>{
  const plan=await prepareSessionHandoff(request);
  if((await checked(()=>port.authorize(plan)))!==true)return {state:'blocked',reason:'unauthorized'};
  const claim=await checked(()=>port.reserve(plan));
  if(claim?.kind==='replayed'){
    const receipt=matchingReceipt(plan,claim.receipt);
    if(receipt)return {state:'queued',receipt,replayed:true};
  }
  if(claim?.kind!=='acquired'||!isId(claim.fence))return {state:'blocked',reason:'source-not-reserved'};
  const old=await checked(()=>port.retire(plan,claim.fence));
  if(!old||old.state!=='confirmed-stopped'||old.backgroundClear!==true||!sameScope(plan.scope,old.scope)||
    old.sessionId!==plan.fromSessionId||old.attemptId!==plan.fromAttemptId||!isId(old.receiptId))
    return {state:'blocked',reason:'retirement-unconfirmed'};
  // Authority may have changed while waiting for termination. The transaction checks again.
  if((await checked(()=>port.authorize(plan)))!==true)return {state:'blocked',reason:'unauthorized'};
  const retirement=Object.freeze({scope:plan.scope,sessionId:old.sessionId,attemptId:old.attemptId,
    receiptId:old.receiptId,state:old.state,backgroundClear:old.backgroundClear});
  const receipt=matchingReceipt(plan,await checked(()=>port.enqueue(plan,claim.fence,retirement)));
  return receipt?{state:'queued',receipt,replayed:false}:{state:'blocked',reason:'enqueue-unconfirmed'};
}
