import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {AcpSelectionV1} from '@rundo/protocol/acp-selection';
import {SqliteRuntimeLedger} from '../src/runtime/ledger.ts';
import {PostgresRuntimeRepository,postgresRuntimeMigration} from '../src/runtime/postgres.ts';

const owner={tenant:'fixtures',actor:'owner'},other={tenant:'fixtures',actor:'another'};
const selected={v:1,configurationRevision:'ab'.repeat(32),
  model:{configId:'model-option',value:'provider/small'},effort:{configId:'budget',value:'e2'}} as const;
const workspace='checkout',enrolled={workspace,configurationRevision:selected.configurationRevision};
const root={workspace,mode:'direct' as const,acpSelection:selected};
const first={channel:'web' as const,installation:'runtime',thread:'direct',messageId:'first',text:'synthetic task'};
test('the versioned selection uses strict opaque IDs; invalid or partial input never means default',()=>{
  assert.deepEqual(AcpSelectionV1.parse(selected),selected);
  for(const value of [{...selected,v:2},{...selected,effort:{configId:'model-option',value:'e2'}},
    {...selected,model:undefined},{...selected,configurationRevision:'stale'},
    {...selected,model:{configId:'display name',value:'model'}},{...selected,effort:null},
    {...selected,effort:{...selected.effort,raw:'prompt'}},{...selected,default:true},null]){
    assert.equal(AcpSelectionV1.safeParse(value).success,false);
  }
});
for(const backend of ['sqlite','postgres'] as const){
  test(backend+' binds explicit model, effort and enrollment to the approval, receipt and one-shot start',async t=>{
    let clock=10;
    const db=backend==='sqlite'?new DatabaseSync(':memory:'):new PGlite();
    t.after(()=>db.close());
    if(db instanceof PGlite)await db.exec(postgresRuntimeMigration);
    const reopen=()=>db instanceof DatabaseSync?new SqliteRuntimeLedger(db,()=>clock):new PostgresRuntimeRepository(db,()=>clock);
    let repo=reopen();
    const send=(evt=first,selection:AcpSelectionV1|undefined=selected)=>
      repo.receive(owner,evt,'local-acp',100,{...root,acpSelection:selection});
    const approve=async(id:string)=>{
      const gate=(await repo.get(owner,id))!.approval!;
      await repo.decideApproval(owner,id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
      return gate;
    };
    const event=(messageId:string)=>({...first,messageId});
    const pending=await send();
    const id=pending.task.id;
    assert.equal(pending.duplicate,false);
    assert.equal(await repo.beginSelectedAcp(owner,id,enrolled),undefined);
    assert.equal(await repo.acpSelectionForReview(other,id),undefined);
    if(db instanceof PGlite)await db.exec(postgresRuntimeMigration);
    repo=reopen();
    assert.deepEqual(await repo.acpSelectionForReview(owner,id),selected);
    assert.deepEqual((await send()).task.approval,pending.task.approval);
    assert.equal((await send()).duplicate,true);
    for(const v of [undefined,{...selected,effort:undefined},{...selected,model:{...selected.model,value:'different'}},
      {...selected,effort:{...selected.effort,value:'e1'}},{...selected,configurationRevision:'cd'.repeat(32)}]){
      await assert.rejects(async()=>repo.receive(owner,first,'local-acp',100,{...root,acpSelection:v}));
    }
    const defaultEvent=event('legacy');
    const plain=(await repo.receive(owner,defaultEvent,'local-acp',100,{workspace,mode:'direct'})).task;
    await assert.rejects(async()=>send(defaultEvent));
    const review=await approve(id);
    assert.equal(await repo.begin(owner,id),false); // An old worker cannot launch at default.
    assert.equal(await repo.beginSelectedAcp(other,id,enrolled),undefined);
    assert.equal(await repo.beginSelectedAcp(owner,id,{...enrolled,configurationRevision:'cd'.repeat(32)}),undefined);
    assert.equal(await repo.beginSelectedAcp(owner,id,{...enrolled,workspace:'other'}),undefined);
    await approve(plain.id);
    assert.equal(await repo.beginSelectedAcp(owner,plain.id,enrolled),undefined);
    const ids=async(pin?:typeof enrolled)=>repo instanceof SqliteRuntimeLedger?
      repo.due('local-acp',16,true,pin).map(x=>x.id):
      (await repo.due('local-acp',16,true,{owner,enrollment:pin})).map(x=>x.id);
    assert.deepEqual(await ids(),[plain.id]);
    assert.deepEqual(await ids({...enrolled,configurationRevision:'dc'.repeat(32)}),[plain.id]);
    assert.deepEqual((await ids(enrolled)).sort(),[plain.id,id].sort());
    assert.equal(await repo.begin(owner,plain.id),true);
    const starts=await Promise.all([repo.beginSelectedAcp(owner,id,enrolled),reopen().beginSelectedAcp(owner,id,enrolled)]);
    const accepted=starts.filter(x=>x!==undefined);
    assert.equal(accepted.length,1);
    const {claimId,...binding}=accepted[0]!;
    assert.deepEqual(binding,{selection:selected,approvalId:review.id,actionDigest:review.actionDigest,expiresAt:review.expiresAt});
    assert.match(claimId,/^[a-f0-9-]{36}$/);
    assert.equal(await repo.begin(owner,id),false);
    assert.equal((await repo.get(owner,id))!.state,'submitting');
    assert.equal((await ids()).includes(id),false);
    assert.equal(await repo.claimRecoveryProbe(owner,id),false);
    await repo.attach(owner,id,'unverified-default-handle');
    assert.equal(await repo.attachSelectedAcp(other,id,claimId,'unverified-other'),false);
    assert.equal(await repo.attachSelectedAcp(owner,id,review.id,'unverified-review-id'),false);
    assert.equal((await repo.get(owner,id))!.externalId,null);
    assert.equal(await repo.attachSelectedAcp(owner,id,claimId,'premature-handle'),false);
    assert.equal(await repo.selectedAcpAdmission(owner,id,claimId,enrolled,false),true);
    assert.equal(await repo.selectedAcpAdmission(owner,id,claimId,enrolled,true),true);
    assert.equal(await repo.selectedAcpAdmission(owner,id,claimId,enrolled,true),false);
    assert.equal(await repo.attachSelectedAcp(owner,id,claimId,'selected-handle'),true);
    assert.equal(await repo.attachSelectedAcp(owner,id,claimId,'other-handle'),false);
    assert.equal((await repo.get(owner,id))!.externalId,'selected-handle');
    const denied=(await send(event('cancel'))).task;
    await approve(denied.id);await repo.flagCancel(owner,denied.id);
    assert.equal(await repo.beginSelectedAcp(owner,denied.id,enrolled),undefined);
    const expires=(await send(event('expired'),{...selected,effort:undefined})).task;
    await approve(expires.id);clock+=100;
    assert.equal(await repo.beginSelectedAcp(owner,expires.id,enrolled),undefined);
    assert.equal((await repo.get(owner,expires.id))!.approval!.state,'expired');
    for(const invalid of [
      ()=>repo.receive(owner,event('wrong-driver'),'plugin',100,root),
      ()=>repo.receive(owner,{...event('wrong-channel'),channel:'cli'},'local-acp',100,root),
      ()=>repo.receive(owner,{...event('wrong-thread'),thread:'worker'},'local-acp',100,root),
      ()=>repo.receive(owner,event('wrong-mode'),'local-acp',100,{...root,mode:'orchestrate'}),
    ])await assert.rejects(async()=>invalid());
    // Fault injection: losing a binding or changing one valid ID must not authorize default or replacement.
    for(const remove of [false,true]){
      const task=(await send(event('corrupt-'+String(remove)))).task;
      await approve(task.id);
      const replaced=JSON.stringify({...selected,model:{...selected.model,value:'replaced'}});
      if(db instanceof DatabaseSync){
        if(remove)db.prepare('DELETE FROM runtime_acp_selections WHERE task_id=?').run(task.id);
        else db.prepare('UPDATE runtime_acp_selections SET binding=? WHERE task_id=?').run(replaced,task.id);
      }else if(remove)await db.query('DELETE FROM rundo_runtime_acp_selections WHERE task_id=$1',[task.id]);
      else await db.query('UPDATE rundo_runtime_acp_selections SET binding=$1 WHERE task_id=$2',[replaced,task.id]);
      await assert.rejects(async()=>repo.beginSelectedAcp(owner,task.id,enrolled));
      await assert.rejects(async()=>repo.begin(owner,task.id));
      assert.equal((await repo.get(owner,task.id))!.state,'queued');
    }
  });
}

test('PostgreSQL unsent retirement and prompt permit are mutually exclusive in either order',async t=>{
  const pg=new PGlite();t.after(()=>pg.close());await pg.exec(postgresRuntimeMigration);
  const sql:string[]=[];
  const first=new PostgresRuntimeRepository(pg);
  const second=new PostgresRuntimeRepository({
    query:(query,params)=>pg.query(query,params),
    transaction:fn=>pg.transaction(tx=>fn({query(query,params){sql.push(query);return tx.query(query,params);}})),
  });
  for(const retireFirst of [true,false]){
    const {task}=await first.receive(owner,{channel:'web',installation:'runtime',thread:'direct',messageId:String(retireFirst),text:'test'},
      'local-acp',30_000,root);
    const {id,actionDigest}=task.approval;
    await first.decideApproval(owner,task.id,{approvalId:id,actionDigest,decision:'approve'});
    const claim=(await first.beginSelectedAcp(owner,task.id,enrolled))!;
    const accept=()=>first.selectedAcpAdmission(owner,task.id,claim.claimId,enrolled,true);
    const retire=()=>second.failUnsentSelectedAcp(owner,task.id,claim.claimId);
    sql.length=0;
    // PGlite serializes transactions; verify both legal winners and the statement boundaries
    // needed on multi-connection PostgreSQL, rather than claiming PGlite creates parallel MVCC.
    const results=await Promise.all(retireFirst?[retire(),accept()]:[accept(),retire()]);
    assert.deepEqual(results,[true,false]);
    assert.match(sql[0]!,/UPDATE rundo_runtime_clock/);
    assert.match(sql[1]!,/FOR UPDATE OF t,a/);
    assert.match(sql[2]!,/NOT EXISTS\(SELECT 1 FROM rundo_runtime_acp_prompt_permits/);
    assert.equal((await first.get(owner,task.id))?.state,retireFirst?'failed':'submitting');
  }
});

for(const backend of ['sqlite','postgres'] as const){
  test(backend+' accepts an unsent login refusal only from the matching local admission, before any prompt permit',async t=>{
    const db=backend==='sqlite'?new DatabaseSync(':memory:'):new PGlite();
    t.after(()=>db.close());
    if(db instanceof PGlite)await db.exec(postgresRuntimeMigration);
    const repo=db instanceof DatabaseSync?new SqliteRuntimeLedger(db,()=>10):new PostgresRuntimeRepository(db,()=>10);
    for(const selectedCase of ['default','default-cancel','selected','admitted','already-attached'] as const){
      const pinned=['selected','admitted'].includes(selectedCase);
      const {task}=await repo.receive(owner,{...first,messageId:selectedCase},'local-acp',60000,
        {workspace,mode:'direct',...(pinned?{acpSelection:selected}:{})});
      const {id:gate,actionDigest:digest}=task.approval!;
      await repo.decideApproval(owner,task.id,{approvalId:gate,actionDigest:digest,decision:'approve'});
      const refuse=(claim:string|null,who=owner,approval=gate,hash=digest)=>repo.failUnsentAcpLogin(who,task.id,approval,hash,claim);
      assert.equal(await refuse(null),false);
      const claim=pinned?(await repo.beginSelectedAcp(owner,task.id,enrolled))!.claimId:null;
      if(!pinned)assert.equal(await repo.begin(owner,task.id),true);
      assert.equal(await refuse(gate),false);
      assert.equal(await refuse(claim,other),false);
      assert.equal(await refuse(claim,owner,task.id),false);
      assert.equal(await refuse(claim,owner,gate,'wrong-digest'),false);
      if(pinned)assert.equal(await refuse(null),false);
      if(selectedCase==='default-cancel')await repo.flagCancel(owner,task.id);
      if(selectedCase==='admitted')assert.equal(await repo.selectedAcpAdmission(owner,task.id,claim!,enrolled,true),true);
      if(selectedCase==='already-attached')await repo.attach(owner,task.id,'external');
      const unsafe=selectedCase==='admitted'||selectedCase==='already-attached';
      assert.equal(await refuse(claim),!unsafe);
      assert.equal(await refuse(claim),false);
      const result=(await repo.get(owner,task.id))!;
      assert.equal(result.state,selectedCase==='admitted'?'submitting':selectedCase==='already-attached'?'running':
        selectedCase==='default-cancel'?'cancelled':'failed');
      if(result.state==='failed')assert.match(result.summary!,/本机 Agent 要求登录/);
      else assert.equal(result.summary,null);
    }
  });
}
