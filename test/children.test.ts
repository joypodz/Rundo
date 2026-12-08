import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Ledger, Conflict } from '../packages/db/src/index.ts';
import { MockDriver } from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import { ControlPlane } from '../tests/helpers/server/legacy-preview/control-plane.ts';
import { makeApp } from '../tests/helpers/server/legacy-preview/app.ts';

const who={tenant:'team',actor:'owner'};
const input={channel:'cli',installation:'mock',thread:'origin',messageId:'root',text:'root task'};
const childInput=(requestId:string)=>({requestId,prompt:'child task'});

function approve(plane:ControlPlane,id:string){
  const gate=plane.get(who,id)!.approval!;
  plane.approve(who,id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
}

test('child request is scoped, capped, independently approved, and does not create channel receipts',async t=>{
  const ledger=new Ledger(':memory:');t.after(()=>ledger.close());
  const driver=new MockDriver(),plane=new ControlPlane(ledger,driver,'mock',undefined,true);
  const root=plane.receive(who,input).task.id;
  assert.throws(()=>plane.spawnMockChild(who,root,childInput('one')),Conflict);
  await plane.tick(who,root);
  const app=makeApp(plane,req=>{
    const actor=req.headers.get('authorization');
    return actor?{...who,actor}:undefined;
  });
  const url='/v1/tasks/'+root+'/children';
  const post=(data:object,actor='owner')=>app.request(url,{method:'POST',
    headers:{authorization:actor,'content-type':'application/json'},body:JSON.stringify(data)});
  assert.equal((await app.request(url)).status,401);
  assert.equal((await post(childInput('one'),'stranger')).status,404);
  assert.equal((await post({...childInput('one'),driver:'unapproved'})).status,400);
  const created=await post(childInput('one'));
  assert.equal(created.status,201);
  const {id:child}=await created.json() as {id:string};
  const duplicate=await post(childInput('one'));
  assert.equal(duplicate.status,200);
  assert.deepEqual(await duplicate.json(),{id:child,duplicate:true});
  assert.equal((await post({requestId:'one',prompt:'different'})).status,409);
  assert.equal((await app.request(url,{headers:{authorization:'stranger'}})).status,404);
  const listing=await app.request(url,{headers:{authorization:'owner'}});
  assert.deepEqual(await listing.json(),{children:[{id:child,depth:1,state:'queued',approvalState:'pending'}]});
  assert.equal((await plane.tick(who,child))?.state,'queued');
  assert.equal(driver.starts,1);
  approve(plane,child);
  await plane.tick(who,child);
  const grandchild=plane.spawnMockChild(who,child,childInput('grandchild'))!.id;
  approve(plane,grandchild);
  await plane.tick(who,grandchild);
  assert.throws(()=>plane.spawnMockChild(who,grandchild,childInput('too deep')),Conflict);
  const treePath='/v1/tasks/'+root+'/tree';
  assert.equal((await app.request(treePath,{headers:{authorization:'stranger'}})).status,404);
  const tree=await app.request(treePath,{headers:{authorization:'owner'}});
  assert.deepEqual(await tree.json(),{nodes:[
    {id:root,parentId:null,depth:0,state:'running',approvalState:null},
    {id:child,parentId:root,depth:1,state:'running',approvalState:'approved'},
    {id:grandchild,parentId:child,depth:2,state:'running',approvalState:'approved'},
  ]});
  const narrowed=await app.request('/v1/tasks/'+child+'/tree',{headers:{authorization:'owner'}});
  assert.deepEqual(await narrowed.json(),{nodes:[
    {id:child,parentId:null,depth:0,state:'running',approvalState:'approved'},
    {id:grandchild,parentId:child,depth:1,state:'running',approvalState:'approved'},
  ]});
  // Completed descendants still consume the budget.
  await plane.cancel(who,grandchild);
  driver.finish(plane.get(who,grandchild)!.externalId!,'cancelled');
  assert.equal((await plane.tick(who,grandchild))?.state,'cancelled');
  for(let i=0;i<6;i++)plane.spawnMockChild(who,root,childInput('child-'+i));
  assert.throws(()=>plane.spawnMockChild(who,root,childInput('too many')),Conflict);
  assert.equal(ledger.receipts(who,'accepted').length,1);
  assert.equal(ledger.receipts(who).length,0);
});

test('parent completion and explicit stop persist cancellation throughout the tree',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-children-')),filename=join(dir,'ledger.sqlite');
  let ledger=new Ledger(filename);t.after(async()=>{ledger.close();await rm(dir,{recursive:true,force:true});});
  const driver=new MockDriver();
  let plane=new ControlPlane(ledger,driver,'mock',undefined,true);
  const root=plane.receive(who,input).task.id;
  await plane.tick(who,root);
  const child=plane.spawnMockChild(who,root,childInput('child'))!.id;
  approve(plane,child);
  await plane.tick(who,child);
  const grandchild=plane.spawnMockChild(who,child,childInput('grandchild'))!.id;
  driver.finish(plane.get(who,root)!.externalId!,'succeeded');
  await plane.tick(who,root);
  ledger.close();
  ledger=new Ledger(filename);plane=new ControlPlane(ledger,driver,'mock',undefined,true);
  assert.equal(plane.get(who,child)?.state,'cancel_requested');
  assert.equal(plane.get(who,grandchild)?.state,'cancelled');
  assert.equal(plane.get(who,grandchild)?.approval?.state,'withdrawn');
  assert.throws(()=>plane.spawnMockChild(who,child,childInput('late')),Conflict);
  assert.deepEqual(plane.spawnMockChild(who,root,childInput('child')),{id:child,duplicate:true});
  await plane.tick(who,child);
  driver.finish(plane.get(who,child)!.externalId!,'cancelled');
  await plane.tick(who,child);
  assert.equal(plane.get(who,child)?.state,'cancelled');
  assert.equal(ledger.receipts(who).length,1);

  const next=plane.receive(who,{...input,messageId:'stop-root'}).task.id;
  await plane.tick(who,next);
  const pending=plane.spawnMockChild(who,next,childInput('pending'))!.id;
  assert.equal((await plane.cancel(who,next))?.state,'cancel_requested');
  assert.equal(plane.get(who,pending)?.approval?.state,'withdrawn');
  assert.equal(plane.get(who,pending)?.state,'cancelled');
});

test('external roots and disabled preview cannot create child tasks',async t=>{
  const ledger=new Ledger(':memory:');t.after(()=>ledger.close());
  const driver=new MockDriver(),enabled=new ControlPlane(ledger,driver,'mock',undefined,true);
  const disabled=new ControlPlane(ledger,driver,'mock');
  const root=enabled.receive(who,input).task.id;
  await enabled.tick(who,root);
  assert.equal(disabled.spawnMockChild(who,root,childInput('one')),undefined);
  const scope={tenant:who.tenant,channel:'slack',installation:'sample'} as const;
  const external=enabled.receiveExternal(scope,who,{...input,channel:scope.channel,installation:scope.installation},()=>true)!.task;
  await enabled.tick(who,external.id);
  assert.equal(enabled.spawnMockChild(who,external.id,childInput('one')),undefined);
});

test('a child lease expires after restart, prevents a late start and cascades to descendants',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-child-lease-')),filename=join(dir,'ledger.sqlite');
  let now=1_000_000;
  let ledger=new Ledger(filename,()=>now);
  const driver=new MockDriver();
  t.after(async()=>{ledger.close();await rm(dir,{recursive:true,force:true});});
  let plane=new ControlPlane(ledger,driver,'mock',undefined,true);
  const root=plane.receive(who,input).task.id;
  await plane.tick(who,root);
  const running=plane.spawnMockChild(who,root,childInput('running'))!.id;
  approve(plane,running);
  await plane.tick(who,running);
  now+=50_000;
  const leaf=plane.spawnMockChild(who,running,childInput('leaf'))!.id;
  approve(plane,leaf);
  const app=makeApp(plane,req=>req.headers.get('authorization')==='owner'?who:{...who,actor:'other'});
  const renew=(id:string,authorization='owner')=>app.request('/v1/tasks/'+id+'/lease',{method:'POST',headers:{authorization}});
  assert.equal((await renew(root)).status,404);
  assert.equal((await renew(leaf,'other')).status,404);
  const originalExpiry=1_300_000;
  assert.deepEqual(await (await renew(leaf)).json(),{expiresAt:originalExpiry});
  const renewed=await renew(running);
  assert.deepEqual(await renewed.json(),{expiresAt:1_350_000});
  assert.deepEqual(await (await renew(leaf)).json(),{expiresAt:1_350_000});
  now=1_350_000;
  assert.equal((await renew(running)).status,409);

  ledger.close();ledger=new Ledger(filename,()=>now);plane=new ControlPlane(ledger,driver,'mock',undefined,true);
  assert.equal(ledger.begin(who,leaf),false);
  assert.throws(()=>plane.spawnMockChild(who,running,childInput('late')),Conflict);
  assert.ok(ledger.expireChildLeases()>0);
  assert.equal(ledger.expireChildLeases(),0);
  assert.equal(plane.get(who,leaf)?.state,'cancelled');
  assert.equal(plane.get(who,running)?.state,'cancel_requested');
  assert.equal(plane.get(who,root)?.state,'running');
  await plane.tick(who,running);
  assert.equal(plane.get(who,running)?.state,'cancel_requested');
  driver.finish(plane.get(who,running)!.externalId!,'cancelled');
  await plane.tick(who,running);
  assert.equal(plane.get(who,running)?.state,'cancelled');
});

test('child artifact input grants are scoped to the parent and part of the replay fingerprint',async t=>{
  const {randomUUID}=await import('node:crypto');
  const db=new Ledger(':memory:');t.after(()=>db.close());
  const plane=new ControlPlane(db,new MockDriver(),'mock',undefined,true);
  const root=plane.receive(who,input).task.id;
  const unrelated=plane.receive(who,{...input,messageId:'other-root'}).task.id;
  const save=(id:string)=>db.writeMockArtifact(who,id,{requestId:randomUUID(),name:'sample.txt',text:'private content'})!.ref;
  const first=save(root),second=save(root),outside=save(unrelated);
  await plane.tick(who,root);
  const request={...childInput('one'),artifactRefs:[first,second]};
  assert.throws(()=>plane.spawnMockChild(who,root,{...request,artifactRefs:[outside]}),Conflict);
  const {id}=plane.spawnMockChild(who,root,request)!;
  assert.deepEqual(plane.spawnMockChild(who,root,{...request,artifactRefs:[second,first]}),{id,duplicate:true});
  assert.throws(()=>plane.spawnMockChild(who,root,{...request,artifactRefs:[]}),Conflict);
  const stored=db.childInputs(who,id)!;
  assert.equal(stored.length,2);
  assert.ok(stored.every(item=>item.text===undefined));
  assert.equal(db.childInputs({...who,actor:'other'},id),undefined);
  approve(plane,id);await plane.tick(who,id);
  const descendant=plane.spawnMockChild(who,id,{...childInput('grandchild'),artifactRefs:[first]})!.id;
  assert.equal(db.childInputs(who,descendant)?.[0].ref,first);
});
