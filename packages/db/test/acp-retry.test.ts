import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {prepareSessionHandoff,type HandoffPlan} from '@rundo/core';
import {PGlite} from '@electric-sql/pglite';
import {SqliteRuntimeLedger} from '../src/runtime/ledger.ts';
import {PostgresRuntimeRepository,postgresRuntimeMigration} from '../src/runtime/postgres.ts';
import {SqliteRuntimeFollowups} from '../src/runtime/followups.ts';

const owner={tenant:'fixture',actor:'owner'},scope={workspace:'root',configurationRevision:'ac'.repeat(32)};
const selected={v:1,configurationRevision:scope.configurationRevision,model:{configId:'engine',value:'synthetic/test'},
  effort:{configId:'depth',value:'high'}} as const;
for(const engine of ['sqlite','postgres'] as const){
  test(engine+': one explicit, scoped retry review; previous approvals, siblings and ambiguous failures grant nothing',async t=>{
    const db=engine==='sqlite'?new DatabaseSync(':memory:'):new PGlite();
    t.after(()=>db.close());
    if(db instanceof PGlite)await db.exec(postgresRuntimeMigration);
    const open=()=>db instanceof DatabaseSync?new SqliteRuntimeLedger(db):new PostgresRuntimeRepository(db);
    const repo=open();
    const follow=db instanceof DatabaseSync&&repo instanceof SqliteRuntimeLedger?new SqliteRuntimeFollowups(db,repo):undefined;
    async function prepareSource(pinned=true,withFollowup=false){
      const {task}=await repo.receive(owner,{channel:'web',installation:'runtime',thread:'direct',messageId:randomUUID(),text:'same private task'},
        'local-acp',900000,{workspace:scope.workspace,mode:'direct',applyMemories:true,...(pinned?{acpSelection:selected}:{})});
      const {id,actionDigest}=task.approval!;
      await repo.decideApproval(owner,task.id,{approvalId:id,actionDigest,decision:'approve'});
      const externalId=randomUUID(),retirementId=randomUUID();
      if(pinned){
        const claim=await repo.beginSelectedAcp(owner,task.id,scope);assert.ok(claim);
        assert.equal(await repo.selectedAcpAdmission(owner,task.id,claim.claimId,scope,true),true);
        assert.equal(await repo.attachSelectedAcp(owner,task.id,claim.claimId,externalId),true);
      }else{assert.equal(await repo.begin(owner,task.id),true);await repo.attach(owner,task.id,externalId);}
      if(withFollowup)assert.ok(follow!.offer(owner,task.id,{requestId:randomUUID(),mode:'queue',text:'different instruction'}));
      const confirmation={action:'prepare-new-approval' as const,approvalId:id,actionDigest,externalId,retirementId};
      const status={state:'failed' as const,summary:'private provider message'};
      if(repo instanceof SqliteRuntimeLedger){assert.ok(repo.recordFinal(owner,task.id,externalId,status));repo.applyFinal(owner,task.id);}
      else assert.ok(await repo.recordLocalFinal(owner,task.id,externalId,status));
      const retire=()=>repo.recordAcpRetirement(owner,{receiptId:retirementId,externalId,runId:task.id,sessionId:'session',
        owner:owner.actor,workspace:scope.workspace,sourceConfigurationRevision:scope.configurationRevision,processGroupGone:true,backgroundClear:true});
      return {task,confirmation,retire};
    }
    const source=await prepareSource(),sibling=await prepareSource(),nopin=await prepareSource(false);
    const {task,confirmation}=source;
    assert.equal(await repo.createPendingAcpRetry(owner,task.id,scope,confirmation),undefined);
    await source.retire();await sibling.retire();await nopin.retire();
    assert.equal(await repo.createPendingAcpRetry(owner,nopin.task.id,scope,nopin.confirmation),undefined);
    assert.equal(await repo.createPendingAcpRetry(owner,sibling.task.id,scope,confirmation),undefined);
    for(const changed of [{approvalId:randomUUID()},{retirementId:randomUUID()},{externalId:randomUUID()},{actionDigest:'a'.repeat(64)}])
      assert.equal(await repo.createPendingAcpRetry(owner,task.id,scope,{...confirmation,...changed}),undefined);
    assert.equal(await repo.createPendingAcpRetry({...owner,actor:'stranger'},task.id,scope,confirmation),undefined);
    assert.equal(await repo.createPendingAcpRetry({...owner,tenant:'elsewhere'},task.id,scope,confirmation),undefined);
    assert.equal(await repo.createPendingAcpRetry(owner,task.id,{...scope,workspace:'other'},confirmation),undefined);
    assert.equal(await repo.createPendingAcpRetry(owner,task.id,{...scope,configurationRevision:'12'.repeat(32)},confirmation),undefined);
    if(follow){
      const changed=await prepareSource(true,true);await changed.retire();
      assert.equal(await repo.createPendingAcpRetry(owner,changed.task.id,scope,changed.confirmation),undefined);
    }
    const handoffScope={tenant:owner.tenant,owner:owner.actor,threadId:'direct',workspace:scope.workspace};
    const alt={scope:handoffScope,agentId:'alternative',configurationRevision:'ac'.repeat(31)+'11',access:'read' as const};
    const handoff=async(s:typeof source)=>prepareSessionHandoff({requestId:randomUUID(),reason:'manual',nextInstruction:'new task',
      source:{scope:handoffScope,sessionId:s.task.id,agentId:'codex',configurationRevision:scope.configurationRevision,
        attemptId:s.confirmation.externalId,revision:(await repo.handoffRevision(owner,s.task.id))!,access:'read',publicSummary:'done',artifacts:[]},target:alt});
    const port=repo.handoffPort(owner,{admission:(plan:HandoffPlan)=>({reviewedDigest:plan.digest,
      source:{scope:handoffScope,agentId:'codex',driverId:'local-acp',configurationRevision:scope.configurationRevision,access:'read',
        sessionId:plan.fromSessionId,attemptId:plan.fromAttemptId},
      target:{...alt,driverId:'alternative',maximumAccess:'read',enforcedAccess:'read'}}),retire:async()=>undefined});
    const primaryPlan=await handoff(source);
    assert.equal(await port.authorize(primaryPlan),true);
    assert.equal((await port.reserve(await handoff(sibling))).kind,'acquired'); // Handoff wins for sibling.
    assert.equal(await repo.createPendingAcpRetry(owner,sibling.task.id,scope,sibling.confirmation),undefined);
    await repo.addMemoryRule(owner,scope.workspace,'do not silently append me');
    const results=await Promise.all([repo,open()].map(conn=>conn.createPendingAcpRetry(owner,task.id,scope,confirmation)));
    assert.equal(await port.authorize(primaryPlan),false);assert.equal((await port.reserve(primaryPlan)).kind,'blocked');
    assert.equal(results.filter(r=>r?.created).length,1);assert.equal(results[0]!.taskId,results[1]!.taskId);
    const receipt=results[0]!,retry=(await repo.get(owner,receipt.taskId))!;
    assert.equal(retry.text,task.text);assert.equal(retry.state,'queued');assert.equal(retry.approval?.state,'pending');
    assert.notEqual(retry.id,task.id);assert.notEqual(retry.approval!.id,confirmation.approvalId);
    assert.notEqual(retry.approval!.actionDigest,confirmation.actionDigest);
    assert.deepEqual(await repo.acpSelectionForReview(owner,retry.id),selected);
    assert.equal(await repo.beginSelectedAcp(owner,retry.id,scope),undefined);
    await assert.rejects(async()=>repo.decideApproval(owner,retry.id,{approvalId:confirmation.approvalId,actionDigest:confirmation.actionDigest,decision:'approve'}));
    assert.equal((await repo.get(owner,retry.id))?.approval?.state,'pending');
    assert.equal((await repo.get(owner,task.id))?.state,'failed');
    await repo.decideApproval(owner,retry.id,{approvalId:retry.approval!.id,actionDigest:retry.approval!.actionDigest,decision:'approve'});
    assert.equal(await repo.begin(owner,retry.id),false);
    assert.equal(await repo.beginSelectedAcp(owner,retry.id,{...scope,configurationRevision:'12'.repeat(32)}),undefined);
    const secondClaim=await repo.beginSelectedAcp(owner,retry.id,scope);assert.ok(secondClaim);
    const secondId=randomUUID(),secondReceipt=randomUUID(),secondStatus={state:'failed' as const,summary:'verified second attempt ended'};
    assert.equal(await repo.selectedAcpAdmission(owner,retry.id,secondClaim.claimId,scope,true),true);
    assert.equal(await repo.attachSelectedAcp(owner,retry.id,secondClaim.claimId,secondId),true);
    if(repo instanceof SqliteRuntimeLedger){assert.ok(repo.recordFinal(owner,retry.id,secondId,secondStatus));repo.applyFinal(owner,retry.id);}
    else assert.ok(await repo.recordLocalFinal(owner,retry.id,secondId,secondStatus));
    assert.ok(await repo.recordAcpRetirement(owner,{receiptId:secondReceipt,externalId:secondId,runId:retry.id,sessionId:'second',
      owner:owner.actor,workspace:scope.workspace,sourceConfigurationRevision:scope.configurationRevision,processGroupGone:true,backgroundClear:true}));
    assert.ok(await repo.failedAcpAttempt(owner,retry.id,scope));
    assert.equal(await repo.createPendingAcpRetry(owner,retry.id,scope,{action:'prepare-new-approval',approvalId:retry.approval!.id,
      actionDigest:retry.approval!.actionDigest,externalId:secondId,retirementId:secondReceipt}),undefined); // No retry loop.

    assert.deepEqual(await open().createPendingAcpRetry(owner,task.id,scope,confirmation),{...receipt,created:false});
  });
}
