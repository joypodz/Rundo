import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';

const who={tenant:'fixture',actor:'owner'};
const input={channel:'web' as const,installation:'runtime',thread:'direct',messageId:'one',text:'fixture task'};

it('keeps an exact scoped claim across a database restart without starting an ambiguous attempt twice',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-runtime-ledger-')),path=join(dir,'runtime.sqlite');
  let db=new DatabaseSync(path),ledger=new SqliteRuntimeLedger(db,()=>1000);
  try{
    const {task}=ledger.receive(who,input,'local-acp',100);
    expect(ledger.receive(who,input,'local-acp').duplicate).toBe(true);
    expect(()=>ledger.receive({...who,actor:'other'},input,'local-acp')).toThrow();
    expect(ledger.begin(who,task.id)).toBe(false);
    const gate=task.approval!;
    expect(()=>ledger.decideApproval(who,task.id,{approvalId:gate.id,actionDigest:'bad',decision:'approve'})).toThrow();
    ledger.decideApproval(who,task.id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
    expect(ledger.begin(who,task.id)).toBe(true);
    expect(ledger.appendOutput({...who,actor:'other'},task.id,'original-execution','m1','foreign')).toBe(false);
    expect(ledger.appendOutput(who,task.id,'unattached','m1','must stay hidden')).toBe(true);
    expect(ledger.appendOutput(who,task.id,'original-execution','m1','receipt pending')).toBe(true);
    expect(ledger.readOutput(who,task.id,0)).toEqual([]);
    expect(ledger.recordUsage(who,task.id,'unattached',{used:1,size:99})).toBe(true);
    expect(ledger.recordUsage(who,task.id,'original-execution',{used:2,size:10})).toBe(true);
    expect(ledger.sessionTree(who,task.id)?.[0]).toMatchObject({contextUsed:null,contextSize:null});
    const tool={key:'b'.repeat(64),kind:'search',status:'completed'} as const;
    expect(ledger.recordTool(who,task.id,'unattached',{...tool,kind:'read'})).toBe(true);
    expect(ledger.recordTool(who,task.id,'original-execution',tool)).toBe(true);
    expect(ledger.recordTool(who,task.id,'original-execution',tool)).toBe(false);
    expect(ledger.toolSummary(who,task.id)).toEqual([]);
    db.close();db=new DatabaseSync(path);ledger=new SqliteRuntimeLedger(db,()=>1050);
    expect(ledger.get(who,task.id)?.state).toBe('submitting');
    expect(ledger.begin(who,task.id)).toBe(false);
    ledger.attach(who,task.id,'original-execution');
    expect(ledger.recordUsage(who,task.id,'unattached',{used:3,size:4})).toBe(false);
    expect(ledger.recordUsage({...who,actor:'other'},task.id,'original-execution',{used:3,size:4})).toBe(false);
    expect(ledger.recordUsage(who,task.id,'original-execution',{used:11,size:10})).toBe(false);
    expect(ledger.sessionTree(who,task.id)?.[0]).toMatchObject({contextUsed:2,contextSize:10});
    expect(ledger.toolSummary(who,task.id)).toEqual([{kind:'search',status:'completed',count:1}]);
    expect(ledger.toolSummary({...who,actor:'other'},task.id)).toEqual([]);
    expect(ledger.appendOutput(who,task.id,'foreign','m2','rejected')).toBe(false);
    expect(ledger.readOutput(who,task.id,0)).toEqual([{seq:2,messageId:'m1',text:'receipt pending'}]);
    expect(ledger.readOutput(who,task.id,2)).toEqual([]);
    expect(ledger.readOutput({...who,actor:'other'},task.id,0)).toEqual([]);
    ledger.finish(who,task.id,'foreign',{state:'succeeded',summary:'invalid'});
    expect(ledger.get(who,task.id)?.state).toBe('running');
    ledger.finish(who,task.id,'original-execution',{state:'succeeded',summary:'confirmed'});
    expect(ledger.get(who,task.id)?.state).toBe('succeeded');
    expect(ledger.get({...who,actor:'other'},task.id)).toBeUndefined();
  }finally{db.close();await rm(dir,{recursive:true,force:true});}
});

it('expires an approved but unclaimed task rather than launching after its deadline',()=>{
  const db=new DatabaseSync(':memory:');
  let now=1000;
  const ledger=new SqliteRuntimeLedger(db,()=>now);
  try{
    const {task}=ledger.receive(who,input,'local-acp',100);
    const gate=task.approval!;
    ledger.decideApproval(who,task.id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
    now=1100;
    expect(ledger.begin(who,task.id)).toBe(false);
    expect(ledger.get(who,task.id)).toMatchObject({state:'cancelled',approval:{state:'expired'}});
  }finally{db.close();}
});

it('keeps unapproved work out of the pump and continues to expire it at capacity',()=>{
  const db=new DatabaseSync(':memory:');
  let now=1000;
  const ledger=new SqliteRuntimeLedger(db,()=>now);
  try{
    const pending=ledger.receive(who,input,'local-acp',100).task;
    const approved=ledger.receive(who,{...input,messageId:'two'},'local-acp',200).task;
    const gate=approved.approval!;
    ledger.decideApproval(who,approved.id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
    expect(ledger.due('local-acp',16,false)).toEqual([]);
    expect(ledger.due('local-acp')).toEqual([{...who,id:approved.id,starts:1}]);
    now=1100;
    expect(ledger.due('local-acp',16,false)).toEqual([{...who,id:pending.id,starts:0}]);
    now=1200;
    expect(ledger.due('local-acp',16,false).map(row=>row.starts)).toEqual([0,0]);
    now=1001;
    expect(ledger.begin(who,approved.id)).toBe(false);
    expect(ledger.get(who,approved.id)?.approval?.state).toBe('expired');
  }finally{db.close();}
});

it('reconciles only the attached terminal receipt after a restart',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-receipt-')),path=join(dir,'runtime.sqlite');
  let db=new DatabaseSync(path),ledger=new SqliteRuntimeLedger(db,()=>1000);
  try{
    const {task}=ledger.receive(who,input,'local-acp');
    const gate=task.approval!;
    ledger.decideApproval(who,task.id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
    expect(ledger.begin(who,task.id)).toBe(true);
    expect(ledger.recordFinal(who,task.id,'original',{state:'cancelled'})).toBe(false);
    const final={state:'succeeded' as const,summary:'verified result'};
    expect(ledger.recordFinal(who,task.id,'original',final)).toBe(true);
    expect(ledger.recordFinal(who,task.id,'original',final)).toBe(true);
    expect(ledger.recordFinal(who,task.id,'original',{state:'failed',summary:'conflict'})).toBe(false);
    expect(ledger.applyFinal(who,task.id)).toBe(false);
    ledger.attach(who,task.id,'original');
    db.close();db=new DatabaseSync(path);ledger=new SqliteRuntimeLedger(db,()=>1100);
    expect(ledger.applyFinal({...who,actor:'other'},task.id)).toBe(false);
    expect(ledger.applyFinal(who,task.id)).toBe(true);
    expect(ledger.get(who,task.id)).toMatchObject({state:'succeeded',summary:'verified result'});
    expect(ledger.applyFinal(who,task.id)).toBe(false);
  }finally{db.close();await rm(dir,{recursive:true,force:true});}
});

it('creates independently approved workspace-scoped children and fences depth',()=>{
  const db=new DatabaseSync(':memory:');
  const ledger=new SqliteRuntimeLedger(db,()=>1000);
  const request='d1608942-6d97-47ba-b252-0687076d5101';
  const launch=(task:ReturnType<SqliteRuntimeLedger['receive']>['task'],handle:string)=>{
    const gate=task.approval!;
    ledger.decideApproval(who,task.id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
    expect(ledger.begin(who,task.id)).toBe(true);
    ledger.attach(who,task.id,handle);
  };
  try{
    const direct=ledger.receive(who,input,'local-acp').task;
    launch(direct,'direct-handle');
    expect(ledger.spawnSession(who,direct.id,request,'blocked')).toBeUndefined();
    const root=ledger.receive(who,{...input,messageId:'orchestrate'},'local-acp',900_000,
      {workspace:'registered',mode:'orchestrate'}).task;
    launch(root,'root-handle');
    expect(ledger.spawnSession({...who,actor:'other'},root.id,request,'blocked')).toBeUndefined();
    const child=ledger.spawnSession(who,root.id,request,'synthetic child')!.task;
    expect(ledger.spawnSession(who,root.id,request,'synthetic child')).toMatchObject({task:{id:child.id},duplicate:true});
    expect(()=>ledger.spawnSession(who,root.id,request,'changed')).toThrow();
    expect(ledger.begin(who,child.id)).toBe(false);
    expect(ledger.sessionNode(who,child.id)).toMatchObject({rootId:root.id,parentId:root.id,workspace:'registered',depth:1,active:false});
    launch(child,'child-handle');
    const grandchild=ledger.spawnSession(who,child.id,request,'synthetic grandchild')!.task;
    expect(ledger.sessionNode(who,grandchild.id)).toMatchObject({rootId:root.id,parentId:child.id,depth:2});
    launch(grandchild,'grandchild-handle');
    expect(ledger.spawnSession(who,grandchild.id,request,'blocked')).toBeUndefined();
    const waiting=ledger.spawnSession(who,child.id,'b81423f9-2e11-4abd-91b0-99053e6e867c','queued')!.task;
    ledger.finish(who,root.id,'foreign-handle',{state:'succeeded',summary:'irrelevant'});
    expect(ledger.get(who,child.id)?.state).toBe('running');
    ledger.finish(who,root.id,'root-handle',{state:'succeeded',summary:'confirmed'});
    expect(ledger.get(who,child.id)?.state).toBe('cancel_requested');
    expect(ledger.get(who,grandchild.id)?.state).toBe('cancel_requested');
    expect(ledger.get(who,waiting.id)).toMatchObject({state:'cancelled',approval:{state:'withdrawn'}});
    expect(ledger.get(who,direct.id)?.state).toBe('running');
  }finally{db.close();}
});

it('pins a plan revision, creates only selected children, and prevents them from starting early',()=>{
  const db=new DatabaseSync(':memory:'),ledger=new SqliteRuntimeLedger(db,()=>1000);
  try{
    const ownerTask=ledger.receive(who,input,'local-acp',900_000,{mode:'orchestrate',workspace:'project'}).task;
    const step1={id:'77dd7ace-cf00-4d7d-92a8-f065a9dd141d',text:'synthetic first',enabled:true};
    const step2={id:'ac378cae-5a12-479d-85be-c832afaa925f',text:'synthetic omitted',enabled:false};
    const first=ledger.savePlan(who,ownerTask.id,0,[step1,step2])!;
    assertPlan(first,1,'pending');
    expect(ledger.plan({...who,actor:'other'},ownerTask.id)).toBeUndefined();
    const revision=ledger.savePlan(who,ownerTask.id,1,[{...step1,text:'modified'},step2])!;
    assertPlan(revision,2,'pending');
    expect(()=>ledger.confirmPlan(who,ownerTask.id,1,first.digest)).toThrow();
    expect(ledger.sessionTree(who,ownerTask.id)).toHaveLength(1);
    const approval=ownerTask.approval!;
    ledger.decideApproval(who,ownerTask.id,{approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'});
    expect(ledger.begin(who,ownerTask.id)).toBe(false);
    expect(ledger.confirmPlan(who,ownerTask.id,2,revision.digest)?.state).toBe('confirmed');
    expect(ledger.confirmPlan(who,ownerTask.id,2,revision.digest)?.state).toBe('confirmed');
    const [root,child]=ledger.sessionTree(who,ownerTask.id)!;
    expect(root.id).toBe(ownerTask.id);expect(child.depth).toBe(1);
    expect(ledger.sessionTree(who,child.id)?.map(node=>node.id)).toEqual([root.id,child.id]);
    expect(ledger.sessionTree({...who,actor:'other'},child.id)).toBeUndefined();
    expect(child.elapsedMs).toBeNull();
    expect(ledger.sessionTree(who,ownerTask.id)).toHaveLength(2);
    const childApproval=ledger.get(who,child.id)!.approval!;
    expect(childApproval.state).toBe('pending');
    ledger.decideApproval(who,child.id,{approvalId:childApproval.id,actionDigest:childApproval.actionDigest,decision:'approve'});
    expect(ledger.begin(who,child.id)).toBe(false);
    expect(ledger.begin(who,ownerTask.id)).toBe(true);
    ledger.attach(who,ownerTask.id,'root-proof');
    expect(ledger.begin(who,child.id)).toBe(true);
    expect(ledger.sessionTree(who,child.id)?.[0]?.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(ledger.sessionTree(who,child.id)?.[1]?.elapsedMs).toBeNull();
  }finally{db.close();}
  function assertPlan(value:unknown,revision:number,state:string){
    expect(value).toMatchObject({revision,state,digest:expect.stringMatching(/^[0-9a-f]{64}$/)});
  }
});


it('counts a cumulative USD observation only once per attached run and only on the observed UTC day',()=>{
  const db=new DatabaseSync(':memory:');
  let now=Date.UTC(2026,0,2);
  const ledger=new SqliteRuntimeLedger(db,()=>now);
  try{
    expect(ledger.reportedSpend(who)).toEqual({dayUtc:'2026-01-02',usdMicros:null});
    const {task}=ledger.receive(who,input,'local-acp'),approval=task.approval!;
    ledger.decideApproval(who,task.id,{approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'});
    ledger.begin(who,task.id);
    ledger.recordUsage(who,task.id,'unattached',{used:10,size:100,usdMicros:90_000});
    ledger.recordUsage(who,task.id,'attached',{used:10,size:100,usdMicros:25_000});
    expect(ledger.reportedSpend(who).usdMicros).toBeNull();
    ledger.attach(who,task.id,'attached');
    ledger.recordUsage(who,task.id,'attached',{used:10,size:100,usdMicros:25_000});
    ledger.recordUsage(who,task.id,'attached',{used:10,size:100,usdMicros:20_000});
    expect(ledger.reportedSpend(who)).toEqual({dayUtc:'2026-01-02',usdMicros:25_000});
    expect(ledger.reportedSpend({...who,actor:'other'}).usdMicros).toBeNull();
    now+=86_400_000;
    ledger.recordUsage(who,task.id,'attached',{used:10,size:100,usdMicros:40_000});
    expect(ledger.reportedSpend(who)).toEqual({dayUtc:'2026-01-03',usdMicros:15_000});
    ledger.recordUsage(who,task.id,'attached',{used:10,size:100});
    now-=86_400_000;
    expect(ledger.reportedSpend(who)).toEqual({dayUtc:'2026-01-03',usdMicros:15_000});
  }finally{db.close();}
});

it('pauses only new launches for the owner at the reported limit and resumes after the UTC rollover',()=>{
  const db=new DatabaseSync(':memory:');
  let now=Date.UTC(2026,0,2,23,59,50);
  const ledger=new SqliteRuntimeLedger(db,()=>now);
  const other={...who,actor:'another-owner'};
  const approve=(principal:typeof who,messageId:string)=>{
    const {task}=ledger.receive(principal,{...input,messageId},'local-acp'),approval=task.approval!;
    ledger.decideApproval(principal,task.id,{approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'});
    return task.id;
  };
  try{
    expect(ledger.spendLimit(who)).toEqual({revision:0,limitCents:null});
    expect(ledger.saveSpendLimit(who,{revision:0,limitCents:42})).toEqual({revision:1,limitCents:42});
    expect(ledger.saveSpendLimit(who,{revision:0,limitCents:null})).toBeUndefined();
    const existing=approve(who,'billing-first');
    expect(ledger.begin(who,existing)).toBe(true);
    ledger.attach(who,existing,'fixture-run');
    ledger.recordUsage(who,existing,'fixture-run',{used:10,size:100,usdMicros:420_000});
    const blocked=approve(who,'billing-second'),unrelated=approve(other,'billing-third');
    const ready=()=>ledger.due('local-acp').map(work=>work.id);
    expect(ready()).toContain(existing);
    expect(ready()).not.toContain(blocked);
    expect(ready()).toContain(unrelated);
    expect(ledger.begin(who,blocked)).toBe(false);
    expect(ledger.get(who,blocked)?.state).toBe('queued');
    expect(ledger.begin(other,unrelated)).toBe(true);
    now+=10_000;
    expect(ready()).toContain(blocked);
    expect(ledger.begin(who,blocked)).toBe(true);
  }finally{db.close();}
});

it.each(['attached-first','receipt-first','wrong-receipt'])('publishes a local terminal only after the exact committed pair (%s)',order=>{
  const db=new DatabaseSync(':memory:'),seen:string[]=[];
  const ledger=new SqliteRuntimeLedger(db,()=>1000,{projectLocalFinal(id,source){
    const task=db.prepare('SELECT state FROM runtime_tasks WHERE id=?').get(id);
    seen.push([source,task?.state,db.isTransaction?'inside':'committed'].join('-'));
    throw Error('disconnected observer');
  }});
  try{
    const {task}=ledger.receive(who,input,'local-acp');
    const gate=task.approval!;
    ledger.decideApproval(who,task.id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
    expect(ledger.begin(who,task.id)).toBe(true);
    const final={state:'succeeded' as const,summary:'confirmed'};
    const attach=()=>ledger.attach(who,task.id,'live-run');
    if(order==='attached-first')attach();
    else{
      expect(ledger.recordFinal(who,task.id,order==='receipt-first'?'live-run':'other',final)).toBe(true);
      expect(ledger.get(who,task.id)?.state).toBe('submitting');
      expect(seen).toEqual([]);
      attach();
    }
    if(order!=='receipt-first'){
      expect(ledger.get(who,task.id)?.state).toBe('running');
      expect(seen).toEqual([]);
      expect(ledger.recordFinal(who,task.id,'live-run',final)).toBe(true);
    }
    expect(seen).toEqual(['web-succeeded-committed']);
    expect(ledger.get(who,task.id)?.state).toBe('succeeded');
    expect(ledger.applyFinal(who,task.id)).toBe(false);
    expect(seen).toHaveLength(1);
  }finally{db.close();}
});
