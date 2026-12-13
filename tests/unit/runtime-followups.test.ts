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

it('uses no write transactions for empty polls but still detects native and ordinary inputs',()=>{
  const db=new DatabaseSync(':memory:');let now=1000;
  try{
    const {task,store}=opened(db,()=>now);
    const changes=()=>db.prepare('SELECT total_changes() AS n').get()?.n;
    const before=changes();
    for(let i=0;i<100;i++){now++;expect(store.claim(who,task.id,'fixed-run')).toBeUndefined();}
    expect(changes()).toBe(before);
    const incoming={id:'from-native',mode:'queue' as const,text:'synthetic',reviewedNative:true as const};
    expect(store.claim(who,task.id,'fixed-run',at=>at===now?incoming:undefined)).toEqual(incoming);
    const {item}=store.offer(who,task.id,{requestId:'q',mode:'queue',text:'queued'})!;
    now=item.expiresAt;
    expect(store.claim(who,task.id,'fixed-run')).toBeUndefined();
    now=1001;
    expect(()=>store.decide(who,task.id,item.id,item.digest,true)).toThrow();
  }finally{db.close();}
});

it('polls a deferred Web queue without writer churn and fences a clock rollback observed by a different task',()=>{
  const db=new DatabaseSync(':memory:');let now=1000;
  try{
    const {ledger,task,store}=opened(db,()=>now);
    const {task:otherTask}=ledger.receive(who,{channel:'web',installation:'runtime',thread:'direct',messageId:'other',text:'other'},'local-acp');
    const start=otherTask.approval!;
    ledger.decideApproval(who,otherTask.id,{approvalId:start.id,actionDigest:start.actionDigest,decision:'approve'});
    ledger.begin(who,otherTask.id);ledger.attach(who,otherTask.id,'other-run');
    const proposal=(requestId:string)=>store.offerChat(who,task.id,ledger.sessionNode(who,task.id)!.workspace,
      task.approval!.id,{requestId,text:'additional details'})!.item;
    const first=proposal('q1'),second=proposal('q2');
    expect(first.id).not.toBe(second.id);
    store.decide(who,task.id,first.id,first.digest,true);
    const changes=()=>db.prepare('SELECT total_changes() AS n').get()?.n;
    const before=changes();
    for(let i=0;i<100;i++){
      now+=100;
      expect(store.claim(who,task.id,'fixed-run',undefined,false)).toBeUndefined();
      expect(store.claim(who,otherTask.id,'other-run',undefined,false)).toBeUndefined();
    }
    expect(changes()).toEqual(before);
    now=first.expiresAt;
    expect(store.claim(who,otherTask.id,'other-run',undefined,false)).toBeUndefined();
    now=1200;
    expect(()=>store.decide(who,task.id,second.id,second.digest,true)).toThrow();
    expect(store.claim(who,task.id,'fixed-run',undefined,true)).toBeUndefined();
    expect(store.list(who,task.id)?.map(x=>x.state)).toEqual(['expired','expired']);
  }finally{db.close();}
});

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
