import assert from 'node:assert/strict';
import test from 'node:test';
import {Ledger,MockDevices} from '../packages/db/src/index.ts';
import {MockDriver} from '../packages/agent-drivers/src/mock.ts';
import {ControlPlane} from '../apps/server/src/control-plane.ts';
import {makeApp} from '../apps/server/src/app.ts';
import {chooseMockRoute,type MockOffer} from '../apps/server/src/mock-route.ts';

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
