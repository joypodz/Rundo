import assert from 'node:assert/strict';
import test from 'node:test';
import {Ledger} from '../packages/db/src/index.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';

test('explicit Mock fast text completes locally without jobs, tools, or a sandbox',async t=>{
  const db=new Ledger(':memory:');t.after(()=>db.close());
  const driver=new MockDriver(),who={tenant:'test',actor:'owner'};
  const app=makeApp(new ControlPlane(db,driver,'preview-mock'),req=>req.headers.get('authorization')==='owner'?who:undefined);
  const call=(payload:object,authorization='owner')=>app.request('/v1/mock/fast-text',{method:'POST',
    headers:{authorization,'content-type':'application/json'},body:JSON.stringify(payload)});
  const fixture={v:1,operation:'count',text:'😀\r\nA'};
  assert.equal((await call(fixture,'')).status,401);
  assert.equal((await call({...fixture,workspaceId:'not-authorized'})).status,400);
  assert.equal((await call({...fixture,operation:'shell'})).status,400);
  assert.deepEqual(await (await call(fixture)).json(),{v:1,lane:'mock-text-only',sandboxAllocated:false,modelCalled:false,
    result:{codePoints:4,lines:2,bytes:7}});
  assert.deepEqual((await (await call({v:1,operation:'trim-lines',text:'字  \r\nX '})).json() as {result:unknown}).result,{text:'字\nX'});
  assert.deepEqual(db.runnable(''),[]);
  assert.equal(driver.starts,0);
});
