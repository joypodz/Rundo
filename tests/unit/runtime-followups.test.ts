import {DatabaseSync} from 'node:sqlite';
import {expect,it} from 'vitest';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';
import {SqliteRuntimeFollowups} from '../../packages/db/src/runtime/followups.ts';

const who={tenant:'fixture',actor:'owner'},other={...who,actor:'other'};
function opened(db:DatabaseSync,clock:()=>number){
  const ledger=new SqliteRuntimeLedger(db,clock);
  const {task}=ledger.receive(who,{channel:'web',installation:'runtime',thread:'direct',messageId:'task',text:'synthetic'},'local-acp');
  const gate=task.approval!;
  ledger.decideApproval(who,task.id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
  ledger.begin(who,task.id);ledger.attach(who,task.id,'fixed-run');
  return {ledger,task,store:new SqliteRuntimeFollowups(db,ledger,clock)};
}

it('binds exact approval and duplicate prevention to the same attached run',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const {task,store}=opened(db,()=>1000);
    const initial={mode:'queue' as const,requestId:'queue',text:'only this text'};
    const {item}=store.offer(who,task.id,initial)!;
    expect(store.offer(other,task.id,initial)).toBeUndefined();
    expect(store.offer(who,task.id,initial)).toMatchObject({duplicate:true,item:{id:item.id}});
    expect(()=>store.offer(who,task.id,{...initial,text:'modified'})).toThrow();
    expect(store.claim(who,task.id,'fixed-run')).toBeUndefined();
    expect(store.decide(other,task.id,item.id,item.digest,true)).toBeUndefined();
    expect(()=>store.decide(who,task.id,item.id,'wrong',true)).toThrow();
    store.decide(who,task.id,item.id,item.digest,true);
    expect(store.claim(who,task.id,'another-run')).toBeUndefined();
    expect(store.claim(who,task.id,'fixed-run')).toMatchObject({id:item.id,state:'claimed'});
    expect(store.claim(who,task.id,'fixed-run')).toBeUndefined();
    expect(store.settle(other,task.id,'fixed-run',item.id,'new-prompt')).toBe(false);
    expect(store.settle(who,task.id,'fixed-run',item.id,'new-prompt')).toBe(true);
    expect(store.settle(who,task.id,'fixed-run',item.id,'different-prompt')).toBe(false);
    expect(store.list(who,task.id)?.[0]).toMatchObject({state:'inserted',insertedId:'new-prompt'});
  }finally{db.close();}
});

it('does not skip an uncertain steer or revive expired requests after clock rollback',()=>{
  const db=new DatabaseSync(':memory:');let time=1000;
  try{
    const {task,store}=opened(db,()=>time);
    const {item:queue}=store.offer(who,task.id,{mode:'queue',requestId:'queue',text:'ordered'})!;
    const {item:steer}=store.offer(who,task.id,{mode:'steer',requestId:'steer',text:'priority'})!;
    for(const item of [queue,steer])store.decide(who,task.id,item.id,item.digest,true);
    expect(store.claim(who,task.id,'fixed-run')?.id).toBe(steer.id);
    store.settle(who,task.id,'fixed-run',steer.id);
    expect(store.claim(who,task.id,'fixed-run')).toBeUndefined();
    time=31_000;
    expect(store.list(who,task.id)).toMatchObject([{state:'expired'},{state:'uncertain'}]);
    time=1001;
    expect(()=>store.decide(who,task.id,queue.id,queue.digest,true)).toThrow();
  }finally{db.close();}
});
