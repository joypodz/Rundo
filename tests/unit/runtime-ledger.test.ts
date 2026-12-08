import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime-ledger.ts';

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
    db.close();db=new DatabaseSync(path);ledger=new SqliteRuntimeLedger(db,()=>1050);
    expect(ledger.get(who,task.id)?.state).toBe('submitting');
    expect(ledger.begin(who,task.id)).toBe(false);
    ledger.attach(who,task.id,'original-execution');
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
