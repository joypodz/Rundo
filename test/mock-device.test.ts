import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MockDevices, MockDeviceError, Ledger } from '../packages/db/src/index.ts';
import { MockDriver } from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import { ControlPlane } from '../tests/helpers/server/legacy-preview/control-plane.ts';
import { makeApp } from '../tests/helpers/server/legacy-preview/app.ts';

const who={tenant:'one',actor:'owner'};
const base={v:1,nodeId:'mock-node'} as const;
const registration=()=>({...base,op:'register' as const,requestId:randomUUID()});
const code=(expected:string)=>(error:unknown)=>error instanceof MockDeviceError&&error.code===expected;

test('reconnect replay and duplicate ACK survive a ledger restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-device-')),path=join(dir,'devices.sqlite');
  let now=1_000, store=new MockDevices(path,()=>now);
  t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true});});
  const request=registration();
  const opened=store.request(who,request);
  const leased={...base,leaseId:opened.leaseId!};
  assert.deepEqual(store.request(who,request),opened);
  assert.throws(()=>store.request(who,registration()),code('leased'));
  const first={...leased,op:'status',seq:1,state:'idle'} as const;
  assert.deepEqual(store.request(who,first),{v:1,ack:1,duplicate:false});
  store.close();
  store=new MockDevices(path,()=>now);
  assert.deepEqual(store.request(who,first),{v:1,ack:1,duplicate:true});
  assert.throws(()=>store.request(who,{...first,state:'busy'}),code('sequence_conflict'));
  assert.throws(()=>store.request(who,{...first,seq:3}),code('sequence_conflict'));
  assert.throws(()=>store.request(who,{...leased,op:'resume',after:2}),code('sequence_conflict'));
  assert.deepEqual(store.request(who,{...leased,op:'resume',after:0}).events?.map(e=>({...e})),[{seq:1,state:'idle'}]);
  for(const other of [{...who,tenant:'other'},{...who,actor:'other'}]){
    assert.throws(()=>store.request(other,{...leased,op:'heartbeat'}),code('offline'));
  }
  now+=179_000;
  assert.equal(store.request(who,{...leased,op:'heartbeat'}).expiresAt,now+180_000);
  now+=180_000;
  assert.throws(()=>store.request(who,first),code('offline'));
  const replacement=store.request(who,registration());
  assert.notEqual(replacement.leaseId,leased.leaseId);
  assert.throws(()=>store.request(who,{...leased,op:'resume',after:0}),code('offline'));
  assert.deepEqual(store.request(who,{...leased,leaseId:replacement.leaseId!,op:'resume',after:0}),
    {v:1,nextAfter:0,events:[]});
});

test('replay window, explicit snapshot, and device count are bounded',t=>{
  let now=1_000;const store=new MockDevices(':memory:',()=>now);t.after(()=>store.close());
  const leased={...base,leaseId:store.request(who,registration()).leaseId!};
  for(let seq=1;seq<=65;seq++)store.request(who,{...leased,op:'status',seq,state:seq===65?'busy':'idle'});
  const replay=store.request(who,{...leased,op:'resume',after:1});
  assert.equal(replay.events?.length,64);
  assert.throws(()=>store.request(who,{...leased,op:'resume',after:0}),code('cursor_expired'));
  assert.deepEqual(store.request(who,{...leased,op:'snapshot'}),{v:1,nextAfter:65,state:'busy'});
  for(let i=0;i<15;i++)store.request(who,{...registration(),nodeId:'node-'+i});
  assert.throws(()=>store.request(who,{...registration(),nodeId:'overflow'}),code('capacity'));
  now+=180_000;
  assert.ok(store.request(who,{...registration(),nodeId:'overflow'}).leaseId);
});

test('HTTP requires authorization and rejects arbitrary commands and unknown versions',async t=>{
  const ledger=new Ledger(':memory:'),store=new MockDevices(':memory:');
  t.after(()=>{store.close();ledger.close();});
  const plane=new ControlPlane(ledger,new MockDriver(),'mock');
  const auth=(r:Request)=>r.headers.get('authorization')==='owner'?who:undefined;
  const app=makeApp(plane,auth,store);
  const url='/v1/mock/devices';
  const post=(body:unknown,authorization='owner')=>app.request(url,{method:'POST',headers:{authorization,
    'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await post(registration(),'')).status,401);
  assert.equal((await post({...registration(),command:'not allowed'})).status,400);
  assert.equal((await post({...registration(),v:2})).status,400);
  assert.equal((await post(registration())).headers.get('Cache-Control'),'no-store');
  assert.equal((await makeApp(plane,auth).request(url,{method:'POST',headers:{authorization:'owner'}})).status,404);
});

test('batch status accepts only contiguous scoped records and rolls back the whole batch on conflict',async t=>{
  const ledger=new Ledger(':memory:'),store=new MockDevices(':memory:',()=>1);
  t.after(()=>{store.close();ledger.close();});
  const app=makeApp(new ControlPlane(ledger,new MockDriver(),'mock'),req=>{
    const actor=req.headers.get('authorization');return actor?{...who,actor}:undefined;
  },store);
  const leaseId=store.request(who,registration()).leaseId!,leased={...base,leaseId};
  const post=(entries:unknown[],actor=who.actor)=>app.request('/v1/mock/devices',{
    method:'POST',headers:{authorization:actor,'content-type':'application/json'},
    body:JSON.stringify({...leased,op:'status_batch',entries}),
  });
  const entries=[{seq:1,state:'idle'},{seq:2,state:'busy'}] as const;
  assert.equal((await post([...entries], 'another')).status,404);
  assert.equal((await post([{seq:1,state:'idle'},{seq:3,state:'busy'}])).status,400);
  assert.equal((await post(Array.from({length:13},(_,i)=>({seq:i+1,state:'idle'})))).status,400);
  assert.equal((await post([{seq:1,state:'idle',text:'never accepted'}])).status,400);
  assert.throws(()=>store.request(who,{...leased,op:'status_batch',entries:[{seq:1,state:'idle'},{seq:3,state:'busy'}]}),code('sequence_conflict'));
  assert.deepEqual(store.request(who,{...leased,op:'snapshot'}),{v:1,nextAfter:0,state:null});
  assert.deepEqual(await (await post([...entries])).json(),{v:1,ack:2,duplicate:false});
  assert.deepEqual(await (await post([...entries])).json(),{v:1,ack:2,duplicate:true});
  assert.equal((await post([{seq:2,state:'idle'},{seq:3,state:'busy'}])).status,409);
  assert.deepEqual(store.request(who,{...leased,op:'snapshot'}),{v:1,nextAfter:2,state:'busy'});
});
