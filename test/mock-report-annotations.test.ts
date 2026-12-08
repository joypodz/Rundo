import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Ledger,MockDevices} from '../packages/db/src/index.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';

test('private Web report annotations pin the visible selection, survive restart and do not start a driver',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-annotations-')),file=join(dir,'fixture.sqlite');
  let db=new Ledger(file);
  const devices=new MockDevices(':memory:'),driver=new MockDriver();
  t.after(async()=>{devices.close();db.close();await rm(dir,{recursive:true,force:true});});
  const owner={tenant:'fixture',actor:'owner'},receive=()=>db.receive(owner,{
    channel:'web',installation:'preview',thread:'annotations',messageId:randomUUID(),text:'synthetic'},
    'preview-mock',60_000).task;
  const task=receive(),other=receive(),text='# 计划\r\n😀 预算\n第三行',visible=text.replace(/\r\n/g,'\n');
  const save=(name:string)=>db.writeMockArtifact(owner,task.id,{name,text,requestId:randomUUID()})!.ref.split('/').at(-1)!;
  const artifact=save('fixture.md'),unreviewable=save('fixture.diff');
  const app=()=>makeApp(new ControlPlane(db,driver,'preview-mock'),request=>{
    const actor=request.headers.get('authorization');
    return actor?{...owner,actor}:undefined;
  },devices);
  const route=(id=task.id,ref=artifact)=>'/v1/tasks/'+id+'/artifacts/'+ref+'/annotations';
  const request=(path:string,body?:unknown,authorization='owner')=>app().request(path,{
    method:body===undefined?'GET':'POST',headers:{authorization,'content-type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  const digest=createHash('sha256').update(visible).digest('hex'),start=visible.indexOf('😀'),end=visible.indexOf('\n',start);
  const body={requestId:randomUUID(),previewDigest:digest,start,end,note:'确认预算范围'};
  assert.equal((await request(route(),undefined,'')).status,401);
  assert.equal((await request(route(),body,'other')).status,404);
  assert.equal((await request(route(other.id),body)).status,404);
  assert.equal((await request(route(task.id,unreviewable))).status,404);
  assert.equal((await request(route(),{...body,previewDigest:'0'.repeat(64)})).status,409);
  assert.equal((await request(route(),{...body,end:visible.length+1})).status,409);
  assert.equal((await request(route(),{...body,end:start+1})).status,400);
  const created=await request(route(),body);
  assert.equal(created.status,201);
  const {id}=await created.json() as {id:string};
  db.close();db=new Ledger(file);
  const repeated=await request(route(),body);
  assert.equal(repeated.status,200);
  assert.deepEqual(await repeated.json(),{id,duplicate:true,mockOnly:true});
  assert.equal((await request(route(),{...body,note:'changed on replay'})).status,409);
  const listed=await request(route());
  assert.equal(listed.status,200);
  assert.deepEqual(await listed.json(),{notes:[{id,start,end,quote:'😀 预算',note:body.note}],mockOnly:true});
  assert.equal((await request(route(),undefined,'other')).status,404);
  assert.equal(db.get(owner,task.id)?.approval?.state,'pending');
  assert.equal(driver.starts,0);
});
