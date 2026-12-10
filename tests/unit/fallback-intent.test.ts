import {expect,it} from 'vitest';
import {prepareRateLimitFallbackIntent as prepare,type RateLimitFallbackIntentV1 as Intent,type RateLimitFallbackFacts as Facts} from '../../packages/core/src/index.ts';

const task='1abecbfa-d571-45ce-b05d-2d4715a8c8f1',approval='2abecbfa-d571-45ce-b05d-2d4715a8c8f2',
  retirement='3abecbfa-d571-45ce-b05d-2d4715a8c8f3';
const input=():Intent=>({v:1,tenant:'t1',owner:'local-owner',workspace:'checkout',threadId:'direct',
  sourceTaskId:task,sourceApprovalId:approval,sourceActionDigest:'a'.repeat(64),sourceAgentId:'primary',sourceRevision:'b'.repeat(64),
  targetAgentId:'backup',targetRevision:'c'.repeat(64),sourceModel:'agent-default',targetModel:'agent-default',access:'unrestricted',
  trigger:'sealed-429',maxAttempts:1,context:'none',instruction:'Check the test summary and report the remaining work.',expiresAt:2000});
function observed(digest:string):Facts{
  const i=input(),scope={tenant:i.tenant,owner:i.owner,workspace:i.workspace,threadId:i.threadId};
  const profile={scope,access:i.access,modelSelection:null};
  return {consent:{state:'unused',digest,approvedAt:1000},source:{...profile,driverId:'local-acp',agentId:i.sourceAgentId,revision:i.sourceRevision,
    origin:'web-direct-root',taskId:task,approvalId:approval,actionDigest:i.sourceActionDigest,approvalState:'approved',approvalExpiresAt:2100,
    state:'failed',cancelPending:false,externalId:'source-attempt'},target:{...profile,driverId:'local-acp-handoff',agentId:i.targetAgentId,revision:i.targetRevision},
    exit:{kind:'sealed-429',scope,taskId:task,revision:i.sourceRevision,externalId:'source-attempt',retirementId:retirement,observedAt:1600}};
}

it('seals the exact owner-reviewed recipe in a stable v1 wire order, before any asynchronous copy can change',async()=>{
  const recipe={...input()},pending=prepare(recipe);recipe.instruction='a later edit';
  const r=await pending;
  expect(r.digest).toBe('9dc43288993de018a53814c57849bcada0adb87bc5a3bfa830c74cebce0e442a');
  expect(r.intent.instruction).toBe(input().instruction);expect(Object.isFrozen(r.intent)).toBe(true);
  const reordered=Object.fromEntries(Object.entries(input()).reverse()) as Intent;
  expect((await prepare(reordered)).digest).toBe(r.digest);
  expect(r.matches(observed(r.digest),1600)).toBe(true);
  // No state is consumed by pure matching, so DB code must perform its own single-use CAS.
  expect(r.matches(observed(r.digest),1600)).toBe(true);
});

it('cannot splice a separately valid instruction, scope, approval, registration or deadline onto an owner consent',async()=>{
  const original=await prepare(input());
  for(const change of [{instruction:input().instruction+' Different.'},{instruction:input().instruction.replace(' and ','  and ')},
    {expiresAt:1900},{sourceTaskId:retirement},{sourceApprovalId:retirement},{sourceActionDigest:'d'.repeat(64)},
    {tenant:'other'},{owner:'someone'},{workspace:'other'},{sourceAgentId:'changed'},{targetAgentId:'new'},
    {sourceRevision:'1'.repeat(64)},{targetRevision:'2'.repeat(64)}]){
    const sealed=await prepare({...input(),...change});expect(sealed.digest).not.toBe(original.digest);
    expect(sealed.matches(observed(original.digest),1700)).toBe(false);
  }
});

it('refuses non-v1, extended/missing fields, model aliasing, additional attempts, and unreviewable payloads',async()=>{
  for(const change of [{v:2},{targetAgentId:'primary'},{targetRevision:input().sourceRevision},{trigger:'402'},{maxAttempts:2},
    {context:'previous-summary'},{priorSummary:'tool diagnostics'},{artifacts:[]},{providerOutput:'not part of this grant'},
    {targets:['backup','another']},{newPrompt:'unreviewed'},{request:{method:'POST'}},{sourceModel:'named'},{targetModel:'inherited'},
    {access:'read'},{threadId:'some-im-thread'},{instruction:' hi'},{instruction:'\u202eabc'},{instruction:'\ud800'},
    {instruction:'好'.repeat(1001)},{sourceActionDigest:'short'},{expiresAt:-1},{targetAgentId:undefined}]){
    await expect(prepare({...input(),...change} as Intent)).rejects.toThrow();
  }
  const {targetModel:_,...missing}=input();await expect(prepare(missing as Intent)).rejects.toThrow();
  let accessed=false;
  const getter=Object.defineProperty({...input()},'instruction',{get(){accessed=true;return 'do not evaluate';}});
  await expect(prepare(getter)).rejects.toThrow();expect(accessed).toBe(false);
});

it('only compares fresh, independently scoped and unspent consent, approved source and attributable exit',async()=>{
  const r=await prepare(input()),f=observed(r.digest),check=(data:Facts)=>r.matches(data,1700);
  expect(check(f)).toBe(true);expect(r.matches(f,2000)).toBe(false);expect(r.matches(f,1599)).toBe(false);
  expect(r.matches(undefined,1700)).toBe(false);
  for(const state of ['revoked','consumed'] as const)expect(check({...f,consent:{...f.consent,state}})).toBe(false);
  expect(check({...f,consent:{...f.consent,approvedAt:1601}})).toBe(false);
  for(const change of [{taskId:retirement},{approvalId:retirement},{actionDigest:'d'.repeat(64)},{approvalState:'pending'},
    {approvalExpiresAt:1999},{agentId:'other'},{revision:'d'.repeat(64)},{driverId:'hosted'},
    {origin:'signed-im'},{state:'cancelled'},{cancelPending:true},{modelSelection:{model:'pinned'}},{modelSelection:undefined},
    {access:'read'},{externalId:'other-attempt'}]){
    expect(check({...f,source:{...f.source,...change}} as Facts)).toBe(false);
  }
  for(const change of [{driverId:'hosted'},{agentId:'another'},{revision:'a'.repeat(64)},{access:'read'},
    {modelSelection:{effort:'high'}},{modelSelection:undefined}])expect(check({...f,target:{...f.target,...change}})).toBe(false);
  for(const change of [{taskId:retirement},{externalId:'other-attempt'},{revision:'a'.repeat(64)},{retirementId:''},
    {kind:'429'},{kind:'offline-402'},{kind:'timeout'},{kind:'warning'},{kind:'unconfirmed'},{observedAt:999},{observedAt:1701}])
    expect(check({...f,exit:{...f.exit,...change}})).toBe(false);
  for(const side of ['source','target','exit'] as const)for(const key of ['tenant','owner','workspace','threadId'] as const){
    expect(check({...f,[side]:{...f[side],scope:{...f[side].scope,[key]:'other'}}})).toBe(false);
  }
});
