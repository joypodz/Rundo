import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {SqliteRuntimeLedger} from '../src/runtime/ledger.ts';
import {PostgresRuntimeRepository,postgresRuntimeMigration} from '../src/runtime/postgres.ts';

const owner={tenant:'test',actor:'owner'},workspace='workspace',configurationRevision='ef'.repeat(32);
const enrollment={workspace,configurationRevision},root={workspace,mode:'direct' as const};
const message={channel:'web' as const,installation:'runtime',thread:'direct',text:'fixture private instruction'};
for(const engine of ['sqlite','postgres'] as const){
  test(engine+': countable evidence is scoped to one actual failed and retired approved attempt, not the thread',async t=>{
    const db=engine==='sqlite'?new DatabaseSync(':memory:'):new PGlite();
    t.after(()=>db.close());
    if(db instanceof PGlite)await db.exec(postgresRuntimeMigration);
    const open=()=>db instanceof DatabaseSync?new SqliteRuntimeLedger(db):new PostgresRuntimeRepository(db);
    const store=open(),failed={state:'failed' as const,summary:'fixture private failure'},seen=[];
    for(const mode of ['first','distinct','cancel-intent','missing-final','unretired','mismatched-handle','rate-limit','success','legacy-revision','pinned']){
      const messageId=randomUUID(),driver='local-acp',event={...message,messageId},pinned=mode==='pinned';
      const session={...root,...(pinned?{acpSelection:{v:1 as const,configurationRevision,model:{configId:'model',value:'agent/model'}}}:{})};
      const {task}=await store.receive(owner,event,driver,900000,session);
      const {id:approvalId,actionDigest}=task.approval!,taskId=task.id,externalId=randomUUID(),retirementId=randomUUID();
      const read=()=>open().failedAcpAttempt(owner,taskId,enrollment);
      assert.equal(await read(),undefined);
      await store.decideApproval(owner,taskId,{approvalId,actionDigest,decision:'approve'});
      const claim=pinned?await store.beginSelectedAcp(owner,taskId,enrollment):undefined;
      if(pinned)assert.ok(claim);
      else assert.equal(await store.begin(owner,taskId),true);
      const status=mode==='success'?{state:'succeeded' as const,summary:'done'}:failed;
      if(mode!=='missing-final'){
        const recorded=store instanceof SqliteRuntimeLedger?
          store.recordFinal(owner,taskId,externalId,status):await store.recordLocalFinal(owner,taskId,externalId,status);
        assert.equal(recorded,true);
      }
      const proof={runId:task.id,externalId,receiptId:retirementId,owner:owner.actor,workspace,
        sessionId:'synthetic-session',backgroundClear:true as const,processGroupGone:true as const,
        sourceConfigurationRevision:mode==='legacy-revision'?undefined:configurationRevision,
        ...(mode==='rate-limit'?{issue:'rate-limited' as const}:{})};
      if(mode!=='unretired')assert.equal(await store.recordAcpRetirement(owner,proof),mode!=='missing-final');
      assert.equal(await read(),undefined); // Final and exit may arrive before the insertion handle attaches.
      if(mode==='cancel-intent')await store.flagCancel(owner,taskId);
      const attached=mode==='mismatched-handle'?randomUUID():externalId;
      if(claim){
        assert.equal(await store.selectedAcpAdmission(owner,taskId,claim.claimId,enrollment,true),true);
        assert.equal(await store.attachSelectedAcp(owner,taskId,claim.claimId,externalId),true);
      }else await store.attach(owner,taskId,attached);
      await store.finish(owner,taskId,attached,status);
      if(!['first','distinct','pinned'].includes(mode)){
        assert.equal(await read(),undefined,mode);continue;
      }
      assert.equal(await store.failedAcpAttempt({...owner,actor:'another'},taskId,enrollment),undefined);
      assert.equal(await store.failedAcpAttempt({...owner,tenant:'other'},taskId,enrollment),undefined);
      assert.equal(await store.failedAcpAttempt(owner,taskId,{...enrollment,workspace:'other'}),undefined);
      assert.equal(await store.failedAcpAttempt(owner,taskId,{...enrollment,configurationRevision:'bc'.repeat(32)}),undefined);
      const expected={tenant:owner.tenant,owner:owner.actor,workspace,configurationRevision,taskId,externalId,retirementId,approvalId,actionDigest};
      assert.deepEqual(await read(),expected);
      assert.equal((await store.receive(owner,event,driver,900000,session)).duplicate,true);
      assert.deepEqual(await read(),expected); // Re-open, poll, and intake replay do not mint a second witness.
      seen.push(expected);
    }
    assert.equal(new Set(seen.map(row=>row.taskId)).size,3);
    assert.equal(new Set(seen.map(row=>row.actionDigest)).size,3); // Same Web thread and text, different approvals/tasks.
  });
}
