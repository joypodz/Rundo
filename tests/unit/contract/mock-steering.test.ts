import {previewControlPlane} from '../../helpers/server/preview-control-plane.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Conflict,Ledger} from '../../helpers/server/data/index.ts';
import {MockDriver} from '../../helpers/agent-drivers/in-memory-driver.ts';

const who={tenant:'test',actor:'owner'};
const event={channel:'cli',installation:'test',thread:'test',messageId:'test',text:'mock session'};

test('steering is once-only; an unknown acknowledgement fences follow-on requests across restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-steer-')),path=join(dir,'ledger.sqlite');
  let db=new Ledger(path);t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
  const driver=new MockDriver();
  const issued:string[]=[];
  driver.steerMock=async(_external,id)=>{issued.push(id);throw Error('lost ack');};
  let plane=previewControlPlane(db,driver,'mock');
  const {task}=plane.receive(who,event);
  const request=randomUUID();
  assert.throws(()=>plane.submitMockSteer(who,task.id,request,'one'),Conflict);
  await plane.tick(who,task.id);
  assert.equal(plane.submitMockSteer({...who,tenant:'other'},task.id,request,'one'),undefined);
  const first=plane.submitMockSteer(who,task.id,request,'one')!;
  const second=plane.submitMockSteer(who,task.id,randomUUID(),'two')!;
  assert.deepEqual(plane.submitMockSteer(who,task.id,request,'one'),{id:first.id,duplicate:true});
  assert.throws(()=>plane.submitMockSteer(who,task.id,request,'changed'),Conflict);
  await plane.tick(who,task.id);
  assert.deepEqual(issued,[first.id]);
  db.close();db=new Ledger(path);plane=previewControlPlane(db,driver,'mock');
  await plane.tick(who,task.id);
  assert.deepEqual(issued,[first.id]);
  assert.deepEqual(db.mockSteering(who,task.id)?.map(row=>({...row})),
    [{id:first.id,state:'review'},{id:second.id,state:'pending'}]);
  await plane.cancel(who,task.id);
  assert.deepEqual(db.mockSteering(who,task.id)?.map(row=>({...row})),
    [{id:first.id,state:'review'},{id:second.id,state:'cancelled'}]);
});

test('successful Mock acknowledgement has a durable status without exposing prompt text',async t=>{
  const db=new Ledger(':memory:');t.after(()=>db.close());
  const driver=new MockDriver(),plane=previewControlPlane(db,driver,'mock');
  const {task}=plane.receive(who,event);
  await plane.tick(who,task.id);
  const turn=plane.submitMockSteer(who,task.id,randomUUID(),'private test instruction')!;
  await plane.tick(who,task.id);
  assert.deepEqual(db.mockSteering(who,task.id)?.map(row=>({...row})),[{id:turn.id,state:'acknowledged'}]);
  assert.equal(db.mockSteering({...who,actor:'stranger'},task.id),undefined);
});

test('operator steering advances ahead of pending delegation without overtaking an uncertain send',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-priority-steer-')),path=join(dir,'ledger.sqlite');
  let db=new Ledger(path);t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
  const driver=new MockDriver(),issued:string[]=[];
  driver.steerMock=async(_id,turn)=>{issued.push(turn);};
  let plane=previewControlPlane(db,driver,'preview-mock');
  const {task}=plane.receive(who,event);
  await plane.tick(who,task.id);
  const delegate=Array.from({length:7},(_,i)=>plane.submitMockSteer(who,task.id,randomUUID(),'synthetic '+i,'delegated')!);
  assert.throws(()=>plane.submitMockSteer(who,task.id,randomUUID(),'no reserve use','delegated'),Conflict);
  const request=randomUUID(),operator=plane.submitMockSteer(who,task.id,request,'operator')!;
  assert.throws(()=>plane.submitMockSteer(who,task.id,request,'operator','delegated'),Conflict);
  db.close();db=new Ledger(path);plane=previewControlPlane(db,driver,'preview-mock');
  await plane.tick(who,task.id);
  await plane.tick(who,task.id);
  assert.deepEqual(issued,[operator.id,delegate[0]!.id]);

  const second=plane.receive(who,{...event,messageId:'second'}).task;
  await plane.tick(who,second.id);
  const first=plane.submitMockSteer(who,second.id,randomUUID(),'ambiguous','delegated')!;
  driver.steerMock=async(_id,turn)=>{issued.push(turn);throw Error('lost ack');};
  await plane.tick(who,second.id);
  const pending=plane.submitMockSteer(who,second.id,randomUUID(),'operator after ambiguity')!;
  await plane.tick(who,second.id);
  assert.deepEqual(issued,[operator.id,delegate[0]!.id,first.id]);
  assert.deepEqual(db.mockSteering(who,second.id)?.map(row=>({...row})),[{id:first.id,state:'review'},{id:pending.id,state:'pending'}]);
});

test('an exact owner review is durable, never replays the dropped turn, and releases following human work',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-review-steer-')),file=join(dir,'ledger.sqlite');
  let now=1000,db=new Ledger(file,()=>now);
  t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
  const driver=new MockDriver(),seen:string[]=[];
  driver.steerMock=async(_run,id)=>{seen.push(id);};
  let plane=previewControlPlane(db,driver,'preview-mock');
  const {task}=plane.receive(who,event);
  await plane.tick(who,task.id);
  const first=plane.submitMockSteer(who,task.id,randomUUID(),'not to be replayed')!;
  const later=plane.submitMockSteer(who,task.id,randomUUID(),'next human item')!;
  assert.equal(db.claimMockSteer(who,task.id)?.id,first.id);
  now+=10_001;
  assert.deepEqual(db.mockSteeringReviewChoices(who,task.id),[]); // Not materialized; still sending.
  assert.throws(()=>db.dismissMockSteeringReview(who,task.id,{id:first.id,digest:'0'.repeat(64),requestId:randomUUID()}),Conflict);
  assert.equal(db.claimMockSteer(who,task.id),undefined);
  const [review]=db.mockSteeringReviewChoices(who,task.id);
  assert.equal(review?.id,first.id);
  assert.deepEqual(db.mockSteeringReviewChoices({...who,actor:'other'},task.id),[]);
  const input={...review!,requestId:randomUUID()};
  assert.equal(db.dismissMockSteeringReview({...who,actor:'other'},task.id,input),undefined);
  assert.throws(()=>db.dismissMockSteeringReview(who,task.id,{...input,digest:'f'.repeat(64)}),Conflict);
  const otherConnection=new Ledger(file,()=>now);
  try{
    assert.deepEqual(db.dismissMockSteeringReview(who,task.id,input),{id:first.id,state:'dismissed',duplicate:false});
    assert.deepEqual(otherConnection.dismissMockSteeringReview(who,task.id,input),{id:first.id,state:'dismissed',duplicate:true});
  }finally{otherConnection.close();}
  db.close();db=new Ledger(file,()=>now);plane=previewControlPlane(db,driver,'preview-mock');
  assert.throws(()=>db.dismissMockSteeringReview(who,task.id,{...input,requestId:randomUUID()}),Conflict);
  assert.deepEqual(db.mockSteeringReviewChoices(who,task.id),[]);
  await plane.tick(who,task.id);
  assert.deepEqual(seen,[later.id]);
  assert.deepEqual(db.mockSteering(who,task.id)?.map(row=>({...row})),
    [{id:first.id,state:'dismissed'},{id:later.id,state:'acknowledged'}]);
  assert.equal(db.get(who,task.id)?.state,'running');
});
