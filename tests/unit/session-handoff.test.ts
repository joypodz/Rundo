import {expect,it,vi} from 'vitest';
import {handoffSession,prepareSessionHandoff,type HandoffPort,type HandoffReceipt,
  type HandoffRequest,type HandoffRetirement} from '../../packages/core/src/index.ts';

const scope=Object.freeze({tenant:'team',owner:'owner',threadId:'original-thread',workspace:'work'});
const request=():HandoffRequest=>({
  requestId:'operator-request',reason:'manual',
  source:{scope,sessionId:'before',agentId:'agent-a',configurationRevision:'agent-a-1',attemptId:'attempt-a',
    revision:4,access:'approved-writes',publicSummary:'已修改测试，尚未提交。',
    artifacts:[{id:'change-list',sha256:'a'.repeat(64)}]},
  target:{scope,agentId:'agent-b',configurationRevision:'agent-b-2',access:'unrestricted'},
  nextInstruction:'补齐测试后停下。',
});
const proof=():HandoffRetirement=>({
  scope,sessionId:'before',attemptId:'attempt-a',receiptId:'runtime-exit',state:'confirmed-stopped',backgroundClear:true,
});
function fixture(){
  const requestEvents:string[]=[];
  const authorize=vi.fn<HandoffPort['authorize']>(async()=>{requestEvents.push('auth');return true;});
  const reserve=vi.fn<HandoffPort['reserve']>(async()=>{requestEvents.push('reserve');return {kind:'acquired',fence:'lease-1'};});
  const retire=vi.fn<HandoffPort['retire']>(async()=>{requestEvents.push('retire');return proof();});
  const enqueue=vi.fn<HandoffPort['enqueue']>(async plan=>{
    requestEvents.push('enqueue');
    return {digest:plan.digest,threadId:scope.threadId,successorId:'after'};
  });
  return {port:{authorize,reserve,retire,enqueue},requestEvents};
}

it('passes only bounded reviewed context, preserves original scope and never raises access',async()=>{
  const input=request();
  const plan=await prepareSessionHandoff({...input,source:{...input.source,publicSummary:'中'.repeat(600)+'\x01raw tail',
    artifacts:[{id:'change-list',sha256:'a'.repeat(64),...{toolArgs:'never include extra fields'}}]}});
  expect(Buffer.byteLength(plan.previousSummary)).toBe(1200);
  expect(plan.previousSummary).toBe('中'.repeat(400));
  expect(plan.scope).toEqual(scope);
  expect(plan.effectiveAccess).toBe('approved-writes');
  expect(plan.artifacts).toEqual([{id:'change-list',sha256:'a'.repeat(64)}]);
  expect(plan.digest).not.toBe((await prepareSessionHandoff({...input,nextInstruction:'different'})).digest);
  expect(plan.digest).toMatch(/^[a-f0-9]{64}$/);
  expect(Object.isFrozen(plan.artifacts[0])).toBe(true);
  expect((await prepareSessionHandoff({...input,target:{...input.target,access:'read'}})).effectiveAccess).toBe('read');
});

it.each(['tenant','owner','workspace','threadId'] as const)('refuses to cross a %s boundary before any side effect',async field=>{
  const input=request();
  const {port}=fixture();
  await expect(handoffSession({...input,target:{...input.target,scope:{...scope,[field]:'different'}}},port)).rejects.toThrow();
  expect(port.authorize).not.toHaveBeenCalled();
  expect(port.retire).not.toHaveBeenCalled();
});

it('allows same-agent escalation only to a different pinned configuration',async()=>{
  const input=request(),target={...input.target,agentId:input.source.agentId};
  await expect(prepareSessionHandoff({...input,target})).rejects.toThrow();
  expect((await prepareSessionHandoff({...input,target,reason:'complexity'})).targetAgentId).toBe(input.source.agentId);
  await expect(prepareSessionHandoff({...input,reason:'complexity',target:{...target,
    configurationRevision:input.source.configurationRevision}})).rejects.toThrow();
});

it('queues the replacement only after authoritative stop and renewed authorization',async()=>{
  const {port,requestEvents}=fixture();
  const result=await handoffSession(request(),port);
  expect(result).toMatchObject({state:'queued',receipt:{threadId:scope.threadId,successorId:'after'},replayed:false});
  expect(requestEvents).toEqual(['auth','reserve','retire','auth','enqueue']);
  expect(port.enqueue).toHaveBeenCalledWith(expect.objectContaining({fromAttemptId:'attempt-a',scope,
    previousSummary:'已修改测试，尚未提交。'}),'lease-1',proof());
});

it.each([
  undefined,
  {...proof(),attemptId:'wrong-attempt'},
  {...proof(),sessionId:'another-session'},
  {...proof(),scope:{...scope,workspace:'other-workspace'}},
])('blocks an unconfirmed or out-of-scope exit',async evidence=>{
  const {port}=fixture();
  port.retire.mockResolvedValue(evidence);
  expect(await handoffSession(request(),port)).toEqual({state:'blocked',reason:'retirement-unconfirmed'});
  expect(port.enqueue).not.toHaveBeenCalled();
});

it('never retires on unauthorized calls or unavailable durable reservation',async()=>{
  const {port}=fixture();
  port.authorize.mockResolvedValueOnce(false);
  expect(await handoffSession(request(),port)).toMatchObject({reason:'unauthorized'});
  expect(port.reserve).not.toHaveBeenCalled();
  port.reserve.mockRejectedValueOnce(Error('lost reservation response'));
  expect(await handoffSession(request(),port)).toMatchObject({reason:'source-not-reserved'});
  expect(port.retire).not.toHaveBeenCalled();
});

it('does not enqueue when approval or target enrollment was withdrawn during exit',async()=>{
  const {port}=fixture();
  port.authorize.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect(await handoffSession(request(),port)).toEqual({state:'blocked',reason:'unauthorized'});
  expect(port.retire).toHaveBeenCalledTimes(1);
  expect(port.enqueue).not.toHaveBeenCalled();
});

it('replays only the same scoped committed receipt, without stopping or enqueuing again',async()=>{
  const {port}=fixture(),input=request(),plan=await prepareSessionHandoff(input);
  const receipt:HandoffReceipt={digest:plan.digest,threadId:scope.threadId,successorId:'after'};
  port.reserve.mockResolvedValueOnce({kind:'replayed',receipt});
  expect(await handoffSession(input,port)).toEqual({state:'queued',receipt,replayed:true});
  port.reserve.mockResolvedValueOnce({kind:'replayed',receipt});
  expect(await handoffSession({...input,nextInstruction:'changed'},port)).toMatchObject({reason:'source-not-reserved'});
  expect(port.retire).not.toHaveBeenCalled();
  expect(port.enqueue).not.toHaveBeenCalled();
});

it('honors a durable source-attempt fence and does not retry a lost enqueue acknowledgement',async()=>{
  const {port}=fixture();
  port.reserve.mockResolvedValueOnce({kind:'acquired',fence:'claimed-fence'}).mockResolvedValue({kind:'blocked'});
  const acknowledged=Promise.withResolvers<never>();
  port.enqueue.mockImplementationOnce(()=>acknowledged.promise);
  const first=handoffSession(request(),port);
  await vi.waitFor(()=>expect(port.enqueue).toHaveBeenCalledTimes(1));
  expect(await handoffSession({...request(),requestId:'new-duplicate'},port)).toMatchObject({reason:'source-not-reserved'});
  acknowledged.reject(Error('lost response'));
  expect(await first).toEqual({state:'blocked',reason:'enqueue-unconfirmed'});
  expect(port.retire).toHaveBeenCalledTimes(1);
  expect(port.enqueue).toHaveBeenCalledTimes(1);
});

it('does not report a successor from an incomplete or mismatched receipt',async()=>{
  const {port}=fixture();
  port.enqueue.mockImplementationOnce(async plan=>({digest:plan.digest,threadId:'wrong-thread',successorId:'after'}));
  expect(await handoffSession(request(),port)).toEqual({state:'blocked',reason:'enqueue-unconfirmed'});
  port.enqueue.mockImplementationOnce(async plan=>({digest:plan.digest,threadId:scope.threadId,successorId:''}));
  expect(await handoffSession(request(),port)).toEqual({state:'blocked',reason:'enqueue-unconfirmed'});
});
