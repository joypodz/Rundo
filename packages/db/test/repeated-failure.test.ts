import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {createRuntimeApp} from '../../../apps/server/src/runtime/app.ts';
import {createPostgresRuntimeApp} from '../../../apps/server/src/runtime/postgres-app.ts';
import type {HandoffRuntimeRegistration} from '../../../apps/server/src/runtime/handoff-acp-worker.ts';
import {SqliteRuntimeLedger} from '../src/runtime/ledger.ts';
import {PostgresRuntimeRepository,postgresRuntimeMigration} from '../src/runtime/postgres.ts';
import {SqliteRuntimeFollowups} from '../src/runtime/followups.ts';

const owner={tenant:'fixture',actor:'owner'},scope={workspace:'project',configurationRevision:'ac'.repeat(32)};
const selection={v:1,configurationRevision:scope.configurationRevision,model:{configId:'engine',value:'synthetic/test'},
  effort:{configId:'reason',value:'high'}} as const;
for(const engine of ['sqlite','postgres'] as const){
  test(engine+': repeated failure proposes one distinct, separately approved alternate only for the exact retired retry pair',async t=>{
    const db=engine==='sqlite'?new DatabaseSync(':memory:'):new PGlite();
    t.after(()=>db.close());if(db instanceof PGlite)await db.exec(postgresRuntimeMigration);
    let now=Date.now(),current=true,binds=0;
    const clock=()=>now,ledger=db instanceof DatabaseSync?new SqliteRuntimeLedger(db,clock):new PostgresRuntimeRepository(db,clock);
    const follow=db instanceof DatabaseSync&&ledger instanceof SqliteRuntimeLedger?new SqliteRuntimeFollowups(db,ledger,clock):undefined;
    const target={agentId:'alternate',driverId:'local-alternate',revision:'bd'.repeat(32),enforcedAccess:'unrestricted' as const,
      current:()=>current,grant:{owner:owner.actor,workspace:scope.workspace,root:'/fixture-project'},
      agent:{cwd:'/fixture-project',executable:'/fixture/never-start',args:[]}};
    const make=(enabled:boolean)=>{
      const registration:HandoffRuntimeRegistration={driverId:target.driverId,dispatchApproved:true,
        lookupTarget:(s,id)=>current&&s.owner===owner.actor&&s.tenant===owner.tenant&&s.workspace===scope.workspace&&id===target.agentId?target:undefined,
        manual:{...(enabled?{repeatedFailureTarget:target.agentId}:{}),targets:[{id:target.agentId,label:'Alternate'}],
          source:(s,revision)=>current&&s.workspace===scope.workspace&&revision===scope.configurationRevision?{agentId:'local-acp',access:'unrestricted'}:undefined}};
      const common={owner,clock,ownerToken:'ab'.repeat(32),driverId:'local-acp',handoffSource:scope,handoffTarget:registration,
        hooks:{selectedEnrollment:scope,async bind(){binds++;return undefined;},onText(){}}};
      return db instanceof DatabaseSync?createRuntimeApp({...common,db}):createPostgresRuntimeApp({...common,store:db});
    };
    let app=make(false);
    async function source(who=owner){
      return (await ledger.receive(who,{channel:'web',installation:'runtime',thread:'direct',messageId:randomUUID(),text:'private original request'},
        'local-acp',900000,{workspace:scope.workspace,mode:'direct',acpSelection:selection})).task.id;
    }
    async function fail(taskId:string,opts:{retire?:boolean;rate?:boolean;externalId?:string;followup?:boolean}={},who=owner){
      const task=(await ledger.get(who,taskId))!,gate=task.approval!;assert.equal(gate.state,'pending');
      await ledger.decideApproval(who,taskId,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
      const claim=await ledger.beginSelectedAcp(who,taskId,scope);assert.ok(claim);
      assert.ok(await ledger.selectedAcpAdmission(who,taskId,claim.claimId,scope,true));
      const externalId=opts.externalId??randomUUID(),retirementId=randomUUID();
      assert.ok(await ledger.attachSelectedAcp(who,taskId,claim.claimId,externalId));
      if(opts.followup)assert.ok(follow!.offer(who,taskId,{requestId:randomUUID(),mode:'queue',text:'later intent'}));
      const status={state:'failed' as const,summary:'synthetic private error, not a billing or throttle signal'};
      if(ledger instanceof SqliteRuntimeLedger){assert.ok(ledger.recordFinal(who,taskId,externalId,status));assert.ok(ledger.applyFinal(who,taskId));}
      else assert.ok(await ledger.recordLocalFinal(who,taskId,externalId,status));
      const retire=()=>ledger.recordAcpRetirement(who,{receiptId:retirementId,externalId,runId:taskId,sessionId:randomUUID(),
        owner:who.actor,workspace:scope.workspace,sourceConfigurationRevision:scope.configurationRevision,processGroupGone:true,backgroundClear:true,
        ...(opts.rate?{issue:'rate-limited' as const}:{})});
      if(opts.retire!==false)assert.ok(await retire());
      return {review:{action:'prepare-new-approval' as const,externalId,retirementId,approvalId:gate.id,actionDigest:gate.actionDigest},retire};
    }
    async function pair(options:Parameters<typeof fail>[1]={},who=owner){
      const id=await source(who),first=await fail(id,{},who);
      const receipt=await ledger.createPendingAcpRetry(who,id,scope,first.review);assert.ok(receipt?.created);
      const second=await fail(receipt.taskId,options,who);
      return {id,child:receipt.taskId,second};
    }
    const next=(id:string)=>ledger.handoffLink(owner,id,target.driverId,'next');
    const detail=async(id:string)=>(await (await app.app.request('/v1/runtime/tasks/'+id,
      {headers:{authorization:'Bearer rundo-owner-'+'ab'.repeat(32)}})).json()).task;
    try{
      const ready=await pair(),unknown=await pair({retire:false}),limited=await pair({rate:true});
      const other=await pair({},{...owner,actor:'other'}),sibling=await source();await fail(sibling);
      const changed=follow?await pair({followup:true}):undefined;
      // A syntactically valid retry edge is not evidence if the sealed command changed
      // or the first retirement named by that edge is no longer the recorded receipt.
      const tampered=await pair(),swapped=await pair(),cancelled=await pair();
      const p=db instanceof DatabaseSync?'runtime_':'rundo_runtime_';
      const replace=async(sql:string,...params:string[])=>{
        if(db instanceof DatabaseSync)db.prepare(sql).run(...params);
        else {let i=0;await db.query(sql.replace(/\?/g,()=>'$'+(++i)),params);}
      };
      await replace(`UPDATE ${p}tasks SET text=? WHERE id=?`,'different intent',tampered.child);
      await replace(`UPDATE ${p}acp_retry_links SET source_retirement=? WHERE source_id=?`,randomUUID(),swapped.id);
      await replace(`UPDATE ${p}tasks SET cancel_pending=true WHERE id=?`,cancelled.child);
      // No opt-in, no scheduling. The fully recorded pair alone confers no authority.
      await app.pump();assert.equal(await next(ready.child),undefined);await app.close();
      app=make(true);current=false;await app.pump();assert.equal(await next(ready.child),undefined);
      current=true;
      for(let pass=0;pass<3;pass++)await Promise.all([app.pump(),app.pump()]);
      assert.deepEqual(await ledger.recentFailedRetries(owner,{...scope,configurationRevision:'ff'.repeat(32)},''),[]);
      assert.deepEqual(await ledger.recentFailedRetries(owner,{...scope,workspace:'foreign'},''),[]);
      const found=await next(ready.child);assert.ok(found);
      for(const id of [ready.id,unknown.child,limited.child,other.child,sibling,tampered.child,swapped.child,cancelled.child,...(changed?[changed.child]:[])])assert.equal(await next(id),undefined);
      assert.equal((await ledger.get(owner,ready.id))?.state,'failed');assert.equal((await ledger.get(owner,ready.child))?.state,'failed');
      assert.equal((await ledger.get(owner,found.id))?.externalId,null);
      const view=await detail(found.id);
      assert.equal(view.approval.state,'pending');assert.equal(view.handoffReview.repeatedFailureReview,true);
      assert.equal(view.handoffReview.automaticProviderReview,undefined);
      assert.doesNotMatch(JSON.stringify(view),/private original request|synthetic private error/);
      assert.equal(await app.startHandoff(found.id),'not-started');assert.equal(binds,0);
      await app.close();app=make(true);await app.pump();assert.deepEqual(await next(ready.child),found);
      assert.equal((await ledger.timeline(owner,ready.child)).filter(e=>e.kind==='handoff').length,1);
      // Neither a late receipt nor wall-clock rewind may revive an old retry proposal.
      const then=now;now+=900000;await app.pump();assert.ok(await unknown.second.retire());now=then;
      await app.pump();assert.equal(await next(unknown.child),undefined);
    }finally{await app.close();}
  });
}
