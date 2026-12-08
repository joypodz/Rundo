import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {Ledger,MockDevices} from '../packages/db/src/index.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';
import {chooseMockRoute,type MockOffer} from '../tests/helpers/server/legacy-preview/mock-route.ts';

test('mock routing never downgrades required capability or falls back to an unauthorized agent',()=>{
  const choices:MockOffer[]=[
    {id:'held',execution:'local',features:['steering','recovery'],authorized:false,available:true},
    {id:'available',execution:'local',features:['recovery'],authorized:true,available:true},
    {id:'offline',execution:'local',features:['steering'],authorized:true,available:false},
    {id:'hosted',execution:'hosted',features:['steering','recovery'],authorized:true,available:true},
  ];
  assert.deepEqual(chooseMockRoute(choices,{execution:'local',requires:['recovery']}),{agentId:'available',execution:'local'});
  assert.equal(chooseMockRoute(choices,{execution:'local',requires:['steering']}),undefined);
  assert.equal(chooseMockRoute(choices,{agentId:'held',requires:[]}),undefined);
  assert.deepEqual(chooseMockRoute(choices,{requires:['steering']}),{agentId:'hosted',execution:'hosted'});
});
test('operator route preview does not dispatch tasks and refuses impossible preferences',async t=>{
  const db=new Ledger(':memory:'),devices=new MockDevices(':memory:');
  t.after(()=>{devices.close();db.close();});
  const driver=new MockDriver(),api=new ControlPlane(db,driver,'preview-mock');
  const app=makeApp(api,req=>req.headers.get('authorization')==='owner'?{tenant:'t',actor:'owner'}:undefined,devices);
  const route=(body:unknown,authorization='owner')=>app.request('/v1/mock/route',{method:'POST',
    headers:{authorization,'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await route({},'')).status,401);
  assert.equal((await route({execution:'local'})).status,404);
  assert.equal((await route({requires:['recovery','recovery']})).status,400);
  assert.deepEqual(await (await route({requires:['cancellation']})).json(),
    {v:1,plan:{agentId:'preview-mock',execution:'hosted'},dispatched:false});
  assert.equal(driver.starts,0);
});

test('local Mock route chooses only a scoped and idle node without claiming execution capabilities',async t=>{
  let now=1000;
  const db=new Ledger(':memory:'),devices=new MockDevices(':memory:',()=>now);
  t.after(()=>{db.close();devices.close();});
  const owner={tenant:'fixture',actor:'owner'},other={...owner,actor:'other'};
  const plane=new ControlPlane(db,new MockDriver(),'preview-mock');
  const app=makeApp(plane,req=>req.headers.get('authorization')==='owner'?owner:other,devices);
  const ask=(value:unknown,actor='owner')=>app.request('/v1/mock/route',{method:'POST',headers:{
    authorization:actor,'content-type':'application/json',
  },body:JSON.stringify(value)});
  const first={v:1 as const,nodeId:'b-node'},second={v:1 as const,nodeId:'a-node'};
  for(const node of [first,second]){
    const {leaseId}=devices.request(owner,{...node,op:'register',requestId:randomUUID()});
    assert.ok(leaseId);
    devices.request(owner,{...node,op:'status',leaseId,seq:1,state:'idle'});
  }
  assert.equal((await ask({execution:'local'},'other')).status,404);
  assert.deepEqual(await (await ask({execution:'local'})).json(),
    {v:1,plan:{agentId:'preview-mock-device',execution:'local',nodeId:'a-node'},dispatched:false});
  assert.deepEqual(await (await ask({nodeId:'b-node'})).json(),
    {v:1,plan:{agentId:'preview-mock-device',execution:'local',nodeId:'b-node'},dispatched:false});
  assert.equal((await ask({nodeId:'b-node',execution:'hosted'})).status,400);
  assert.equal((await ask({nodeId:'b-node',requires:['steering']})).status,404);
  now+=180_000;
  assert.equal((await ask({execution:'local'})).status,404);
  assert.equal(db.runnable('').length,0);
});
