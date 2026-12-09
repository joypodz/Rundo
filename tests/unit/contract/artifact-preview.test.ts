import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {Ledger,MockDevices} from '../../helpers/server/data/index.ts';
import {MockDriver} from '../../helpers/agent-drivers/in-memory-driver.ts';
import {makeApp} from '../../helpers/server/legacy-preview/app.ts';
import {ControlPlane} from '../../helpers/server/legacy-preview/control-plane.ts';
import {previewArtifact} from '../../../apps/server/src/runtime/artifact-preview.ts';

test('artifact preview preserves unicode boundaries and caps the encoded card',()=>{
  const id=randomUUID(),content=('🧪"\\\u0001').repeat(2300).slice(0,10_000);
  const output=previewArtifact(id,'diff.txt',content);
  assert.equal(output.truncated,true);
  assert.match(JSON.stringify(output),/artifact:/);
  assert.ok([...JSON.stringify(output)].length<=4000);
  assert.ok(Buffer.byteLength(JSON.stringify(output))<=15*1024);
  assert.ok(content.startsWith(output.text));
  // No half emoji is introduced by trimming a Unicode scalar.
  assert.ok(!/[\ud800-\udfff]$/u.test(output.text));
  assert.deepEqual(previewArtifact(id,'tiny.txt','hi'),{v:1,kind:'artifact_preview',name:'tiny.txt',text:'hi',truncated:false,originalBytes:2});
});

test('authorized preview points back to the intact local artifact and is not visible to another actor',async t=>{
  const db=new Ledger(':memory:'),devices=new MockDevices(':memory:');
  t.after(()=>{devices.close();db.close();});
  const who={tenant:'test',actor:'owner'},plane=new ControlPlane(db,new MockDriver(),'preview-mock');
  const {task}=plane.receive(who,{channel:'cli',installation:'fixture',thread:'local',messageId:'preview',text:'not rendered'});
  const text='🧪'.repeat(4050);
  const artifact=plane.ledger.writeMockArtifact(who,task.id,{requestId:randomUUID(),name:'test.log',text})!;
  const app=makeApp(plane,req=>{
    const actor=req.headers.get('authorization');return actor?{...who,actor}:undefined;
  },devices);
  const download='/v1/artifacts/'+artifact.ref.slice('artifact://'.length),path=download+'/preview';
  assert.equal((await app.request(path)).status,401);
  assert.equal((await app.request(path,{headers:{authorization:'other'}})).status,404);
  const response=await app.request(path,{headers:{authorization:'owner'}});
  assert.equal(response.status,200);
  assert.equal(response.headers.get('Cache-Control'),'no-store');
  assert.equal(response.headers.get('X-Content-Type-Options'),'nosniff');
  const body=await response.text();
  assert.equal((JSON.parse(body) as {fullRef:string}).fullRef,artifact.ref);
  assert.doesNotMatch(body,/not rendered/);
  assert.ok([...body].length<=4000&&Buffer.byteLength(body)<=15*1024);
  assert.equal(await (await app.request(download,{headers:{authorization:'owner'}})).text(),text);
});
