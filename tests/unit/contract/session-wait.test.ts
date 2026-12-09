import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {Ledger} from '../../helpers/server/data/index.ts';
import {MockDriver} from '../../helpers/agent-drivers/in-memory-driver.ts';
import {ControlPlane} from '../../helpers/server/legacy-preview/control-plane.ts';
import {makeApp} from '../../helpers/server/legacy-preview/app.ts';
import {makeSessionWait,WaitLimit} from '../../../apps/server/src/session/wait.ts';

const owner={tenant:'test',actor:'owner'};
const event={channel:'cli',installation:'test',thread:'original',messageId:'main',text:'root task'};
test('bounded await selects only owner subtree and reports actual terminal completion',async t=>{
  const db=new Ledger(':memory:');t.after(()=>db.close());
  const plane=new ControlPlane(db,new MockDriver(),'mock',undefined,true);
  const root=plane.receive(owner,event).task.id;await plane.tick(owner,root);
  const child=plane.spawnMockChild(owner,root,{requestId:'one',prompt:'wait on this'})!.id;
  const unrelated=plane.receive(owner,{...event,messageId:'unrelated'}).task.id;
  const app=makeApp(plane,req=>req.headers.get('authorization')==='owner'?owner:{...owner,actor:'other'});
  const ask=(ids:string[],seconds:number,authorization='owner')=>app.request('/v1/tasks/'+root+'/await',{method:'POST',
    headers:{authorization,'content-type':'application/json'},body:JSON.stringify({ids,seconds})});
  assert.equal((await ask([unrelated],0)).status,404);
  assert.equal((await ask([root],0)).status,404);
  assert.equal((await ask([child],0,'other')).status,404);
  assert.equal((await ask([child,child],0)).status,400);
  assert.equal((await ask([child],11)).status,400);
  assert.deepEqual(await (await ask([child],0)).json(),{tasks:[{id:child,state:'queued'}],complete:false});
  const waiting=ask([child],1);
  await delay(20);
  await plane.cancel(owner,child);
  assert.deepEqual(await (await waiting).json(),{tasks:[{id:child,state:'cancelled'}],complete:true});
});

test('wait slot limit is per principal and immediately reusable after abort',async t=>{
  const db=new Ledger(':memory:');t.after(()=>db.close());
  const plane=new ControlPlane(db,new MockDriver(),'mock',undefined,true);
  const root=plane.receive(owner,event).task.id;await plane.tick(owner,root);
  const id=plane.spawnMockChild(owner,root,{requestId:'one',prompt:'wait on this'})!.id;
  const run=makeSessionWait(db),one=new AbortController(),two=new AbortController();
  const input={ids:[id],seconds:10};
  const active=run(owner,root,input,one.signal),second=run(owner,root,input,two.signal);
  try{
    await assert.rejects(run(owner,root,input,AbortSignal.timeout(100)),WaitLimit);
  }finally{one.abort();two.abort();}
  assert.equal((await active)?.complete,false);
  assert.equal((await second)?.complete,false);
  const last=new AbortController();last.abort();
  assert.equal((await run(owner,root,input,last.signal))?.complete,false);
});

test('asynchronous snapshots reserve their scoped wait slot before issuing database reads',async()=>{
  let queried=0,release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const child='81d4422d-dfcf-46d7-954e-85eae6192bd1';
  const run=makeSessionWait({taskTree:async()=>{
    queried++;await gate;return [{id:child,depth:1,state:'running'}];
  }});
  const input={ids:[child],seconds:0},signal=new AbortController().signal;
  const one=run(owner,'root',input,signal),two=run(owner,'root',input,signal);
  try{
    await assert.rejects(run(owner,'root',input,signal),WaitLimit);
    assert.equal(queried,2);
  }finally{release();}
  assert.deepEqual(await one,{tasks:[{id:child,state:'running'}],complete:false});
  await two;
  assert.ok(await run(owner,'root',input,signal));
  assert.equal(queried,3);
});
