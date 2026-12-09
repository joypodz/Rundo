import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {expect,it,vi} from 'vitest';
import {handoffSession,matchesHandoffLaunch,prepareSessionHandoff,type HandoffPort,type HandoffRequest,type HandoffPlan,type HandoffAdmission} from '../../packages/core/src/index.ts';
import {SqliteRuntimeArtifacts} from '../../packages/db/src/runtime/artifacts.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';

const owner={tenant:'team',actor:'owner'};
const revision='a1'.repeat(32);
const scope={tenant:'team',owner:'owner',threadId:'signed-origin:thread',workspace:'workspace'};
function source(ledger:SqliteRuntimeLedger){
  const {task}=ledger.receive(owner,{channel:'feishu',installation:'feishu-live-test',thread:scope.threadId,
    messageId:randomUUID(),text:'original user message'},'agent-a',900_000,{workspace:scope.workspace,mode:'direct'});
  const gate=task.approval!;
  ledger.decideApproval(owner,task.id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
  expect(ledger.begin(owner,task.id)).toBe(true);
  ledger.attach(owner,task.id,'attempt-a');
  const request:HandoffRequest={requestId:randomUUID(),reason:'manual',
    source:{scope,sessionId:task.id,agentId:'agent-a',attemptId:'attempt-a',configurationRevision:revision,
      revision:ledger.handoffRevision(owner,task.id)!,access:'read',publicSummary:'reviewed context only',artifacts:[]},
    target:{scope,agentId:'agent-b',configurationRevision:'settings-b',access:'unrestricted'},
    nextInstruction:'new approved task instruction'};
  return request;
}
function finalize(ledger:SqliteRuntimeLedger,request:HandoffRequest){
  const {sessionId,attemptId}=request.source;
  expect(ledger.recordFinal(owner,sessionId,attemptId,{state:'succeeded',summary:'finished'})).toBe(true);
  expect(ledger.applyFinal(owner,sessionId)).toBe(true);
  const saved={owner:owner.actor,workspace:scope.workspace,runId:sessionId,externalId:attemptId,sessionId:'acp-wire-session',
    receiptId:randomUUID(),processGroupGone:true as const,backgroundClear:true as const,sourceConfigurationRevision:revision};
  expect(ledger.recordAcpRetirement(owner,{...saved,workspace:'different-workspace'})).toBe(false);
  expect(ledger.recordAcpRetirement(owner,saved)).toBe(true);
  expect(ledger.recordAcpRetirement(owner,{...saved,receiptId:randomUUID()})).toBe(false);
  expect(ledger.recordAcpRetirement(owner,{...saved,sourceConfigurationRevision:'b1'.repeat(32)})).toBe(false);
  expect(ledger.acpRetirement({tenant:owner.tenant,actor:'other'},sessionId)).toBeUndefined();
  return ledger.acpRetirement(owner,sessionId)!;
}
const admission=(plan:HandoffPlan):HandoffAdmission=>({
  reviewedDigest:plan.digest, // Fixture for a trusted approval lookup.
  source:{scope,sessionId:plan.fromSessionId,attemptId:'attempt-a',agentId:'agent-a',driverId:'agent-a',
    configurationRevision:revision,access:'read'},
  target:{scope,agentId:'agent-b',driverId:'agent-b',configurationRevision:'settings-b',
    maximumAccess:'unrestricted',enforcedAccess:'read'},
});
const rejected=async()=>undefined;

it('persists one pending successor and timeline atomically; retries across ledger restart return the same task',async()=>{
  const root=await mkdtemp(join(tmpdir(),'rundo-handoff-'));
  let db=new DatabaseSync(join(root,'runtime.sqlite'));
  try{
    let ledger=new SqliteRuntimeLedger(db);
    const input=source(ledger);
    const artifact=new SqliteRuntimeArtifacts(db,ledger).save(owner,input.source.sessionId,{name:'report.txt',text:'private artifact bytes'})!;
    const request={...input,source:{...input.source,artifacts:[{id:artifact.id,sha256:artifact.sha256}]}};
    const retire=vi.fn<HandoffPort['retire']>(async()=>finalize(ledger,request));
    const result=await handoffSession(request,ledger.handoffPort(owner,{admission,retire}));
    expect(result.state).toBe('queued');
    if(result.state!=='queued')throw Error('missing queue receipt');
    const id=result.receipt.successorId;
    const next=ledger.get(owner,id)!;
    expect(next).toMatchObject({state:'queued',driverId:'agent-b',channel:'feishu',installation:'feishu-live-test',
      thread:scope.threadId,text:request.nextInstruction,approval:{state:'pending'}});
    expect(ledger.sessionNode(owner,id)?.workspace).toBe(scope.workspace);
    expect(ledger.timeline(owner,request.source.sessionId).filter(e=>e.kind==='handoff')).toMatchObject([{state:'queued'}]);
    const context=db.prepare('SELECT context_json FROM runtime_handoffs WHERE successor_id=?').get(id)?.context_json;
    expect(JSON.parse(String(context))).toMatchObject({effectiveAccess:'read',targetConfigurationRevision:'settings-b',
      priorSummary:'reviewed context only',artifacts:[{id:artifact.id,sha256:artifact.sha256}]});
    expect(String(context)).not.toContain('private artifact bytes');
    const gate=next.approval!;
    expect(ledger.handoffLaunchPin(owner,id)).toBeUndefined();
    expect(ledger.dueHandoffStarts(owner,'agent-b','',8)).toEqual([]);
    ledger.decideApproval(owner,id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
    expect(ledger.dueHandoffStarts(owner,'agent-b','',8)).toEqual([id]);
    expect(ledger.dueHandoffStarts(owner,'agent-b',id,8)).toEqual([]);
    expect(ledger.dueHandoffStarts({...owner,actor:'another'},'agent-b','',8)).toEqual([]);
    const pin=ledger.handoffLaunchPin(owner,id)!;
    expect(pin).toMatchObject({scope,taskId:id,targetAgentId:'agent-b',targetConfigurationRevision:'settings-b',
      effectiveAccess:'read',approvalId:gate.id,actionDigest:gate.actionDigest});
    expect(JSON.stringify(pin)).not.toMatch(/reviewed context|new approved task instruction|private artifact/);
    const observation={scope,taskId:id,idempotencyKey:id+':start',planDigest:result.receipt.digest,driverId:'agent-b',agentId:'agent-b',
      configurationRevision:'settings-b',enforcedAccess:'read' as const,approvalId:gate.id,actionDigest:gate.actionDigest,
      instructionDigest:pin.instructionDigest};
    expect(matchesHandoffLaunch(pin,observation,gate.expiresAt-1)).toBe(true);
    expect(matchesHandoffLaunch(pin,observation,gate.expiresAt)).toBe(false);
    expect(matchesHandoffLaunch(pin,{...observation,enforcedAccess:'unrestricted'},gate.expiresAt-1)).toBe(false);
    expect(matchesHandoffLaunch(pin,{...observation,configurationRevision:'changed'},gate.expiresAt-1)).toBe(false);
    expect(matchesHandoffLaunch(pin,{...observation,idempotencyKey:'other:start'},gate.expiresAt-1)).toBe(false);
    expect(ledger.handoffLaunchPin({...owner,actor:'another'},id)).toBeUndefined();
    db.prepare('UPDATE runtime_handoffs SET context_json=? WHERE successor_id=?').run(
      JSON.stringify({...JSON.parse(String(context)),effectiveAccess:'unrestricted'}),id);
    expect(ledger.handoffLaunchPin(owner,id)).toBeUndefined();
    db.prepare('UPDATE runtime_handoffs SET context_json=? WHERE successor_id=?').run(String(context),id);
    db.prepare('UPDATE runtime_tasks SET text=? WHERE id=?').run('changed after review',id);
    expect(ledger.handoffLaunchPin(owner,id)).toBeUndefined();
    db.prepare('UPDATE runtime_tasks SET text=? WHERE id=?').run(request.nextInstruction,id);
    expect(ledger.begin(owner,id)).toBe(false);
    expect(ledger.due('agent-b').some(job=>job.id===id)).toBe(false);
    db.close();db=new DatabaseSync(join(root,'runtime.sqlite'));ledger=new SqliteRuntimeLedger(db);
    expect(await handoffSession(request,ledger.handoffPort(owner,{admission,retire}))).toMatchObject({state:'queued',
      replayed:true,receipt:{successorId:id,threadId:scope.threadId}});
    expect(retire).toHaveBeenCalledTimes(1);
    expect(await handoffSession({...request,requestId:randomUUID()},ledger.handoffPort(owner,{admission,retire})))
      .toEqual({state:'blocked',reason:'source-not-reserved'});
    expect(ledger.get({tenant:owner.tenant,actor:'other'},id)).toBeUndefined();
    const contender=ledger.receive(owner,{channel:'web',installation:'runtime',thread:'direct',
      messageId:'competitor',text:'unrelated work'},'agent-other',900_000,{workspace:scope.workspace,mode:'direct'}).task;
    ledger.decideApproval(owner,contender.id,{approvalId:contender.approval!.id,actionDigest:contender.approval!.actionDigest,decision:'approve'});
    expect(ledger.begin(owner,contender.id)).toBe(true);
    expect(ledger.beginHandoff(owner,id,()=>observation)).toBeUndefined();
    ledger.attach(owner,contender.id,'competing-attempt');
    ledger.finish(owner,contender.id,'competing-attempt',{state:'succeeded',summary:'competing work finished'});
    expect(ledger.beginHandoff({...owner,actor:'another'},id,()=>observation)).toBeUndefined();
    expect(ledger.beginHandoff(owner,id,()=>({...observation,configurationRevision:'changed'}))).toBeUndefined();
    const claimed=ledger.beginHandoff(owner,id,()=>observation)!;
    expect(claimed).toMatch(/^[a-f0-9-]{36}$/);
    expect(ledger.authorizeHandoffLaunch(owner,id,randomUUID(),()=>observation)).toBe(false);
    expect(ledger.authorizeHandoffLaunch(owner,id,claimed,()=>undefined)).toBe(false);
    expect(ledger.beginHandoff(owner,id,()=>observation)).toBeUndefined();
    expect(ledger.due('agent-b').some(job=>job.id===id)).toBe(false);
    expect(ledger.claimRecoveryProbe(owner,id)).toBe(false);
    const blocked=ledger.receive(owner,{channel:'web',installation:'runtime',thread:'direct',
      messageId:'blocked',text:'unrelated work'},'agent-other',900_000,{workspace:scope.workspace,mode:'direct'}).task;
    ledger.decideApproval(owner,blocked.id,{approvalId:blocked.approval!.id,actionDigest:blocked.approval!.actionDigest,decision:'approve'});
    expect(ledger.begin(owner,blocked.id)).toBe(false);
    db.close();db=new DatabaseSync(join(root,'runtime.sqlite'));ledger=new SqliteRuntimeLedger(db);
    expect(ledger.beginHandoff(owner,id,()=>observation)).toBeUndefined();
    ledger.attach(owner,id,'wrong-generic-handle');
    expect(ledger.attachHandoff(owner,id,claimed,'early-handle')).toBe(false);
    expect(ledger.get(owner,id)?.externalId).toBeNull();
    expect(ledger.authorizeHandoffLaunch(owner,id,claimed,()=>observation)).toBe(true);
    expect(ledger.authorizeHandoffLaunch(owner,id,claimed,()=>observation)).toBe(false);
    ledger.flagCancel(owner,id);
    expect(ledger.attachHandoff(owner,id,randomUUID(),'wrong-claim')).toBe(false);
    expect(ledger.attachHandoff(owner,id,claimed,'confirmed-successor')).toBe(true);
    expect(ledger.get(owner,id)?.state).toBe('cancel_requested');
    expect(ledger.due('agent-b').some(job=>job.id===id)).toBe(true);
  }finally{db.close();await rm(root,{recursive:true,force:true});}
});

it('keeps an unconfirmed source fenced across connections and does not create a successor from claimed exit alone',async()=>{
  const root=await mkdtemp(join(tmpdir(),'rundo-handoff-fence-'));
  const file=join(root,'runtime.sqlite'),first=new DatabaseSync(file),second=new DatabaseSync(file);
  try{
    const a=new SqliteRuntimeLedger(first),b=new SqliteRuntimeLedger(second),request=source(a);
    const retire=vi.fn<HandoffPort['retire']>(async()=>({scope,sessionId:request.source.sessionId,attemptId:'attempt-a',
      state:'confirmed-stopped',backgroundClear:true,receiptId:'claimed-exit-with-no-durable-result'}));
    const port=a.handoffPort(owner,{admission,retire});
    expect(await handoffSession(request,port)).toEqual({state:'blocked',reason:'enqueue-unconfirmed'});
    expect(await handoffSession(request,b.handoffPort(owner,{admission,retire}))).toEqual({state:'blocked',reason:'source-not-reserved'});
    expect(retire).toHaveBeenCalledTimes(1);
    expect(first.prepare('SELECT COUNT(*) AS total FROM runtime_tasks').get()?.total).toBe(1);
    expect(a.timeline(owner,request.source.sessionId).some(e=>e.kind==='handoff')).toBe(false);
  }finally{first.close();second.close();await rm(root,{recursive:true,force:true});}
});

it('rejects stale source revisions, foreign scope, and mutated approved handoff payloads',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const ledger=new SqliteRuntimeLedger(db),request=source(ledger);
    const from=await prepareSessionHandoff(request);
    const port=ledger.handoffPort(owner,{admission,retire:rejected});
    expect(await port.reserve({...from,targetAgentId:'different-agent'})).toEqual({kind:'blocked'});
    expect(await ledger.handoffPort({tenant:'team',actor:'other'},{admission,retire:rejected}).reserve(from))
      .toEqual({kind:'blocked'});
    expect(ledger.appendOutput(owner,request.source.sessionId,'attempt-a','new-wire-chunk','output')).toBe(true);
    expect(await port.reserve(from)).toEqual({kind:'blocked'});
    expect(db.prepare('SELECT COUNT(*) AS total FROM runtime_handoffs').get()?.total).toBe(0);
  }finally{db.close();}
});

it('does not enqueue when a referenced artifact belongs to another task',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const ledger=new SqliteRuntimeLedger(db),input=source(ledger);
    const {task}=ledger.receive(owner,{channel:'web',installation:'runtime',thread:'direct',messageId:'other',text:'other'},'agent-a');
    const artifact=new SqliteRuntimeArtifacts(db,ledger).save(owner,task.id,{name:'report.txt',text:'other task context'})!;
    const request={...input,source:{...input.source,artifacts:[{id:artifact.id,sha256:artifact.sha256}]}};
    expect(await handoffSession(request,ledger.handoffPort(owner,{admission,retire:async()=>finalize(ledger,request)})))
      .toEqual({state:'blocked',reason:'enqueue-unconfirmed'});
    expect(ledger.timeline(owner,input.source.sessionId).some(e=>e.kind==='handoff')).toBe(false);
  }finally{db.close();}
});

it('rolls back the successor and approval if writing the handoff timeline fails',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const ledger=new SqliteRuntimeLedger(db),request=source(ledger);
    db.exec(`CREATE TRIGGER fixture_fail_handoff_timeline BEFORE INSERT ON runtime_timeline
      WHEN NEW.kind='handoff' BEGIN SELECT RAISE(ABORT,'fixture failure'); END;`);
    expect(await handoffSession(request,ledger.handoffPort(owner,{admission,retire:async()=>finalize(ledger,request)})))
      .toEqual({state:'blocked',reason:'enqueue-unconfirmed'});
    expect(db.prepare('SELECT COUNT(*) AS total FROM runtime_tasks').get()?.total).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS total FROM runtime_approvals').get()?.total).toBe(1);
    expect(db.prepare('SELECT successor_id FROM runtime_handoffs').get()?.successor_id).toBeNull();
  }finally{db.close();}
});

it('requires reviewed digest, original execution authority and actual target restrictions before a claim',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const ledger=new SqliteRuntimeLedger(db),request=source(ledger),plan=await prepareSessionHandoff(request);
    const valid=admission(plan),retire=vi.fn(rejected);
    const invalid:HandoffAdmission[]=[
      {...valid,reviewedDigest:'0'.repeat(64)},
      {...valid,source:{...valid.source,attemptId:'stale-attempt'}},
      {...valid,source:{...valid.source,driverId:'other-source-driver'}},
      {...valid,source:{...valid.source,configurationRevision:'stale-source-config'}},
      {...valid,target:{...valid.target,scope:{...scope,threadId:'other-thread'}}},
      {...valid,target:{...valid.target,scope:{...scope,owner:'other-owner'}}},
      {...valid,target:{...valid.target,agentId:'some-other-agent'}},
      {...valid,target:{...valid.target,configurationRevision:'stale-target-config'}},
      {...valid,target:{...valid.target,enforcedAccess:'approved-writes'}},
    ];
    for(const facts of invalid){
      const port=ledger.handoffPort(owner,{admission:()=>facts,retire});
      await expect(handoffSession(request,port)).resolves.toEqual({state:'blocked',reason:'unauthorized'});
      await expect(port.reserve(plan)).resolves.toEqual({kind:'blocked'});
    }
    expect(retire).not.toHaveBeenCalled();
    expect(db.prepare('SELECT COUNT(*) AS total FROM runtime_handoffs').get()?.total).toBe(0);
  }finally{db.close();}
});

it('keeps the original fence but writes no successor if target configuration changes before enqueue',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const ledger=new SqliteRuntimeLedger(db),request=source(ledger),plan=await prepareSessionHandoff(request);
    let facts=admission(plan);
    const port=ledger.handoffPort(owner,{admission:()=>facts,retire:rejected});
    const claim=await port.reserve(plan);
    if(claim.kind!=='acquired')throw Error('missing claim');
    const proof=finalize(ledger,request);
    expect(await port.authorize(plan)).toBe(true);
    facts={...facts,target:{...facts.target,configurationRevision:'new-config'}};
    expect(await port.enqueue(plan,claim.fence,proof)).toBeUndefined();
    expect(db.prepare('SELECT successor_id FROM runtime_handoffs').get()?.successor_id).toBeNull();
    expect(db.prepare('SELECT COUNT(*) AS total FROM runtime_tasks').get()?.total).toBe(1);
  }finally{db.close();}
});

it('does not backfill a legacy exit receipt or trust a plan for a different enrolled configuration',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const ledger=new SqliteRuntimeLedger(db),request=source(ledger),id=request.source.sessionId;
    const plan=await prepareSessionHandoff(request);
    const port=ledger.handoffPort(owner,{admission,retire:rejected});
    expect(ledger.recordFinal(owner,id,'attempt-a',{state:'succeeded',summary:'finished'})).toBe(true);
    expect(ledger.applyFinal(owner,id)).toBe(true);
    const original={owner:owner.actor,workspace:scope.workspace,runId:id,externalId:'attempt-a',sessionId:'legacy-session',
      receiptId:randomUUID(),processGroupGone:true as const,backgroundClear:true as const};
    expect(ledger.recordAcpRetirement(owner,original)).toBe(true);
    expect(ledger.recordAcpRetirement(owner,{...original,sourceConfigurationRevision:revision})).toBe(false);
    expect(ledger.acpRetirement(owner,id)?.sourceConfigurationRevision).toBeUndefined();
    expect(await port.reserve(plan)).toEqual({kind:'blocked'});
    expect(db.prepare('SELECT COUNT(*) AS total FROM runtime_handoffs').get()?.total).toBe(0);
  }finally{db.close();}
});

it('commits an already retired handoff only after the competing writer drains, without stranding a reservation',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    let now=Date.now();
    const ledger=new SqliteRuntimeLedger(db,()=>now),input=source(ledger),proof=finalize(ledger,input);
    const request={...input,source:{...input.source,revision:ledger.handoffRevision(owner,input.source.sessionId)!}};
    const {task}=ledger.receive(owner,{channel:'web',installation:'runtime',thread:'direct',
      messageId:randomUUID(),text:'other work in the same workspace'},'agent-other',900_000,{workspace:scope.workspace,mode:'direct'});
    ledger.decideApproval(owner,task.id,{approvalId:task.approval!.id,actionDigest:task.approval!.actionDigest,decision:'approve'});
    expect(ledger.begin(owner,task.id)).toBe(true);
    ledger.attach(owner,task.id,'other-attempt');
    const port=ledger.handoffPort(owner,{retiredOnly:true,admission,retire:async()=>proof});
    expect(await handoffSession(request,port)).toMatchObject({state:'blocked',reason:'enqueue-unconfirmed'});
    expect(db.prepare('SELECT COUNT(*) AS count FROM runtime_handoffs').get()?.count).toBe(0);
    expect(await handoffSession({...request,nextInstruction:'do not use old consent'},port)).toMatchObject({state:'blocked',reason:'enqueue-unconfirmed'});
    ledger.finish(owner,task.id,'other-attempt',{state:'succeeded',summary:'done'});
    const claimed=await handoffSession(request,port);
    expect(claimed.state).toBe('queued');
    if(claimed.state!=='queued')throw Error();
    expect(await handoffSession(request,port)).toEqual({...claimed,replayed:true});
    const gate=ledger.get(owner,claimed.receipt.successorId)!.approval!;
    expect(gate.state).toBe('pending');
    ledger.decideApproval(owner,claimed.receipt.successorId,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
    now=gate.expiresAt;
    expect(ledger.expireHandoffApprovals(owner,'agent-a')).toBe(0);
    expect(ledger.expireHandoffApprovals(owner,'agent-b')).toBe(1);
    expect(ledger.get(owner,claimed.receipt.successorId)).toMatchObject({state:'cancelled',approval:{state:'expired'},externalId:null});
    expect(ledger.expireHandoffApprovals(owner,'agent-b')).toBe(0);
  }finally{db.close();}
});
