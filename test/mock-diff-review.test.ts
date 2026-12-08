import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Ledger,MockDevices} from '../packages/db/src/index.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';

test('Mock diff review approves only an immutable scoped artifact and never authorizes launch or file changes',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-diff-review-')),file=join(dir,'fixture.sqlite');
  let now=Date.now(),db=new Ledger(file,()=>now);
  const devices=new MockDevices(':memory:');
  t.after(async()=>{devices.close();db.close();await rm(dir,{recursive:true,force:true});});
  const owner={tenant:'test',actor:'owner'},driver=new MockDriver();
  const {task:a}=db.receive(owner,{channel:'web',installation:'preview',thread:'test',messageId:randomUUID(),text:'unapproved fixture'},'preview-mock',60_000);
  const {task:b}=db.receive(owner,{channel:'web',installation:'preview',thread:'test',messageId:randomUUID(),text:'other fixture'},'preview-mock');
  const artifact=(id:string,name:string)=>db.writeMockArtifact(owner,id,{requestId:randomUUID(),name,text:'private fixture diff'})!.ref.slice('artifact://'.length);
  const first=db.writeMockArtifact(owner,a.id,{requestId:randomUUID(),name:'mock.diff',
    text:'--- a/sample.txt\n+++ b/sample.txt\n@@ -1,1 +1,1 @@\n-old\n+new\n'})!.ref.slice('artifact://'.length);
  const second=artifact(a.id,'other.diff'),nonDiff=artifact(a.id,'note.txt');
  const app=()=>makeApp(new ControlPlane(db,driver,'preview-mock'),request=>{
    const actor=request.headers.get('authorization');return actor?{...owner,actor}:undefined;
  },devices);
  const base=(taskId:string,id:string)=>'/v1/tasks/'+taskId+'/artifacts/'+id+'/mock-review';
  const post=(path:string,body?:unknown,authorization='owner')=>app().request(path,{method:'POST',
    headers:{authorization,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),
  });
  assert.equal((await post(base(a.id,first),undefined,'other')).status,404);
  assert.equal((await post(base(b.id,first))).status,404);
  assert.equal((await post(base(a.id,nonDiff))).status,404);
  const issued=await (await post(base(a.id,first))).text();
  assert.doesNotMatch(issued,/private fixture/);
  const initial=JSON.parse(issued);
  assert.equal(initial.review.state,'pending');
  db.close();db=new Ledger(file,()=>now);
  assert.deepEqual(await (await post(base(a.id,first))).json(),initial);
  const decision={reviewId:initial.review.id,actionDigest:initial.review.actionDigest,decision:'approved'};
  const secondResult=await (await post(base(a.id,second))).json() as {review:{id:string;actionDigest:string}};
  assert.equal((await post(base(a.id,first)+'/decision',{...decision,actionDigest:secondResult.review.actionDigest})).status,409);
  const body={reviewId:decision.reviewId,actionDigest:decision.actionDigest,before:'old\n',
    baseDigest:createHash('sha256').update('old\n').digest('hex')};
  assert.equal((await post(base(a.id,first)+'/simulate',body)).status,404);
  const accepted=await (await post(base(a.id,first)+'/decision',decision)).json() as {review:{state:string};applied:boolean};
  assert.equal(accepted.review.state,'approved');
  assert.equal(accepted.applied,false);
  assert.equal((await post(base(a.id,first)+'/simulate',body,'other')).status,404);
  assert.equal((await post(base(a.id,first)+'/simulate',{...body,before:'stale'})).status,409);
  const applied=await (await post(base(a.id,first)+'/simulate',body)).json();
  assert.deepEqual(applied,{text:'new\n',resultDigest:createHash('sha256').update('new\n').digest('hex'),
    scope:'memory-only',filesWritten:false,mockOnly:true});
  assert.deepEqual(await (await post(base(a.id,first)+'/decision',decision)).json(),accepted);
  assert.equal((await post(base(a.id,first)+'/decision',{...decision,decision:'rejected'})).status,409);
  now+=300_001;
  assert.equal((await post(base(a.id,second)+'/decision',{reviewId:secondResult.review.id,actionDigest:secondResult.review.actionDigest,decision:'approved'})).status,409);
  assert.equal(db.get(owner,a.id)?.approval?.state,'pending');
  assert.equal(driver.starts,0);
});
