import assert from 'node:assert/strict';
import test from 'node:test';
import {Ledger,MockDevices} from '../packages/db/src/index.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';

test('capabilities require local authentication and reflect enabled features, not claimed integrations',async t=>{
  const db=new Ledger(':memory:'),devices=new MockDevices(':memory:');
  t.after(()=>{devices.close();db.close();});
  const mock=new MockDriver(),plane=new ControlPlane(db,mock,'mock',undefined,true);
  const auth=(req:Request)=>req.headers.get('authorization')==='allowed'?{tenant:'t',actor:'one'}:undefined;
  const path='/v1/mock/capabilities',options={headers:{authorization:'allowed'}};
  const app=makeApp(plane,auth);
  assert.equal((await app.request(path)).status,401);
  const minimal=await (await app.request(path,options)).json() as {driver:{steering:boolean};local:{devices:boolean}};
  assert.equal(minimal.driver.steering,false);
  assert.equal(minimal.local.devices,false);
  const enabled=await (await makeApp(plane,auth,devices).request(path,options)).json();
  assert.deepEqual(enabled,{v:1,mode:'mock-only',storage:'sqlite',
    driver:{id:'mock',protocolVersion:1,recovery:true,cancellation:true,steering:true},
    local:{children:true,devices:true,deviceWebSocket:false,deviceOffers:false,pairing:false,pairedDevicesRequired:false,schedules:false,artifacts:true,agentCatalog:false,channelFixture:false,imFragments:false,fastText:true,hostedReservations:false,agentCallbacks:false},realProviders:false});
});
