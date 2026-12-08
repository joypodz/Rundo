import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {expect,it} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime-app.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime-ledger.ts';

it('journals observed private transitions in order without storing output or mistaking a request for cancellation',async()=>{
  const db=new DatabaseSync(':memory:'),owner={tenant:'fixture',actor:'owner'},token='bd'.repeat(32);
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',hooks:{async bind(){return undefined;},onText(){}}});
  const ledger=new SqliteRuntimeLedger(db);
  const headers={authorization:'Bearer rundo-owner-'+token},prefix='/v1/runtime/tasks';
  const request=(path:string,body?:object)=>runtime.app.request(path,{headers,method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
  try{
    const create=await request(prefix,{messageId:randomUUID(),text:'secret fixture prompt'});
    const {task}=await create.json() as {task:{id:string;approval:{id:string;actionDigest:string}}};
    const {id,approval}=task;
    ledger.decideApproval(owner,id,{approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'});
    expect(ledger.begin(owner,id)).toBe(true);
    ledger.attach(owner,id,'fixture-run');
    expect(ledger.appendOutput(owner,id,'fixture-run','first','private fixture output')).toBe(true);
    ledger.flagCancel(owner,id);
    const uri=prefix+'/'+id+'/timeline';
    const current=await (await request(uri)).json() as {items:{seq:number;kind:string;state:string;at:number}[]};
    expect(current.items.map(item=>item.kind+'.'+item.state)).toEqual([
      'task.queued','approval.pending','approval.approved','task.submitting','task.running','output.attached',
      'cancel.requested','task.cancel_requested',
    ]);
    expect(current.items.map(item=>item.seq)).toEqual([1,2,3,4,5,6,7,8]);
    expect(current.items.every(item=>Number.isSafeInteger(item.at)&&item.at>0)).toBe(true);
    expect(JSON.stringify(current)).not.toContain('fixture');
    expect(ledger.timeline({tenant:'other',actor:owner.actor},id)).toEqual([]);
    expect(ledger.timeline({...owner,actor:'other'},id)).toEqual([]);
    expect((await runtime.app.request(uri)).status).toBe(401);
    ledger.finish(owner,id,'fixture-run',{state:'cancelled'});
    const done=await (await request(uri)).json() as {items:unknown[]};
    expect(done.items.at(-1)).toMatchObject({kind:'task',state:'cancelled',seq:9});
    const wrong=await request(prefix,{messageId:randomUUID(),text:'second fixture'});
    const fenced=(await wrong.json() as {task:typeof task}).task;
    ledger.decideApproval(owner,fenced.id,{approvalId:fenced.approval.id,actionDigest:fenced.approval.actionDigest,decision:'approve'});
    expect(ledger.begin(owner,fenced.id)).toBe(true);
    expect(ledger.appendOutput(owner,fenced.id,'wrong-run','first','do not project')).toBe(true);
    ledger.attach(owner,fenced.id,'right-run');
    expect(ledger.timeline(owner,fenced.id).some(item=>item.kind==='output')).toBe(false);
    expect(ledger.appendOutput(owner,fenced.id,'right-run','second','scoped output')).toBe(true);
    expect(ledger.timeline(owner,fenced.id).filter(item=>item.kind==='output')).toHaveLength(1);
  }finally{await runtime.close();db.close();}
});
