import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {Ledger,MockDevices} from '../packages/db/src/index.ts';

test('Mock device offer stays bound to its original lease and carries no task text or execution authority',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-offer-')),file=join(dir,'ledger.sqlite');
  const who={tenant:'test',actor:'owner'},other={...who,actor:'other'},node={v:1 as const,nodeId:'synthetic'};
  let now=1000,db=new Ledger(file,()=>now),devices=new MockDevices(file,()=>now);
  t.after(async()=>{devices.close();db.close();await rm(dir,{recursive:true,force:true});});
  const inbound={channel:'cli' as const,installation:'fixture',thread:'local',messageId:randomUUID(),text:'private fixture task'};
  const {task}=db.receive(who,inbound,'preview-mock',60_000);
  const {leaseId}=devices.request(who,{...node,op:'register',requestId:randomUUID()});
  assert.ok(leaseId);
  devices.request(who,{...node,leaseId,op:'status',seq:1,state:'idle'});
  const offer={...node,taskId:task.id,requestId:randomUUID()};
  assert.throws(()=>devices.offer(who,offer),/task_unavailable/);
  db.decideApproval(who,task.id,{approvalId:task.approval!.id,actionDigest:task.approval!.actionDigest,decision:'approve'});
  assert.throws(()=>devices.offer(other,offer),/task_unavailable/);
  const first=devices.offer(who,offer);
  assert.deepEqual(devices.offer(who,offer),{...first,duplicate:true});
  assert.throws(()=>devices.offer(who,{...offer,taskId:randomUUID()}),/request_conflict/);
  assert.throws(()=>devices.offer(who,{...offer,requestId:randomUUID()}),/leased/);
  devices.close();db.close();db=new Ledger(file,()=>now);devices=new MockDevices(file,()=>now);
  const pull={...node,leaseId,op:'offers' as const};
  assert.deepEqual(devices.request(who,pull),{v:1,offers:[{id:first.id,taskId:task.id,expiresAt:first.expiresAt}]});
  assert.throws(()=>devices.request(other,pull),/offline/);
  const ack={...node,leaseId,op:'offer_ack' as const,offerId:first.id};
  const report={...node,leaseId,op:'offer_report' as const,offerId:first.id,seq:1,checkpoint:'started' as const};
  const state={...node,leaseId,op:'offer_state' as const,offerId:first.id};
  assert.deepEqual(devices.request(who,state),{v:1,offerId:first.id,state:'offered',mockOnly:true});
  assert.throws(()=>devices.request(who,report),/offer_unavailable/);

  assert.deepEqual(devices.request(who,ack),{v:1,offerId:first.id,duplicate:false});
  assert.deepEqual(devices.request(who,ack),{v:1,offerId:first.id,duplicate:true});
  assert.deepEqual(devices.request(who,state),{v:1,offerId:first.id,state:'accepted',mockOnly:true});
  assert.throws(()=>devices.request(who,{...report,seq:2}),/sequence_conflict/);
  assert.deepEqual(devices.request(who,report),{v:1,offerId:first.id,ack:1,duplicate:false,mockOnly:true});
  assert.throws(()=>devices.request(who,{...report,checkpoint:'progress'}),/sequence_conflict/);
  assert.deepEqual(devices.offerEvents(who,first.id),[{seq:1,checkpoint:'started'}]);
  assert.equal(devices.offerEvents(other,first.id),undefined);
  devices.close();devices=new MockDevices(file,()=>now);
  assert.deepEqual(devices.request(who,report),{v:1,offerId:first.id,ack:1,duplicate:true,mockOnly:true});

  assert.equal(db.get(who,task.id)?.state,'queued');
  assert.equal(db.get(who,task.id)?.externalId,null);
  const pending=devices.offer(who,{...offer,requestId:randomUUID()});
  assert.equal(db.flagCancel(who,task.id)?.state,'cancelled');
  assert.deepEqual(devices.request(who,state),{v:1,offerId:first.id,state:'withdrawn',mockOnly:true});
  assert.throws(()=>devices.request(who,{...report,seq:2,checkpoint:'progress'}),/offer_unavailable/);
  assert.deepEqual(devices.request(who,{...report,seq:2,checkpoint:'withdrawn'}),
    {v:1,offerId:first.id,ack:2,duplicate:false,mockOnly:true});
  assert.deepEqual(devices.offerEvents(who,first.id),[{seq:1,checkpoint:'started'},{seq:2,checkpoint:'withdrawn'}]);

  assert.deepEqual(devices.request(who,pull),{v:1,offers:[]});
  assert.throws(()=>devices.request(who,{...ack,offerId:pending.id}),/offer_unavailable/);
  now+=180_001;
  assert.throws(()=>devices.request(who,ack),/offline/);
  const renewed=devices.request(who,{...node,op:'register',requestId:randomUUID()});
  assert.ok(renewed.leaseId);
  assert.deepEqual(devices.request(who,{...pull,leaseId:renewed.leaseId}),{v:1,offers:[]});
  assert.throws(()=>devices.request(who,{...ack,leaseId:renewed.leaseId!}),/offer_unavailable/);
  assert.deepEqual(devices.offer(who,offer),{...first,duplicate:true});
});
