import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import test from 'node:test';

const {readMockApproval,decideMockApproval}=createRequire(import.meta.url)('../../helpers/vscode-preview/mock-approval.cjs');
test('VS Code approves only the exact pending task and refuses a service that advertises real providers',async t=>{
  const token='f'.repeat(64),id=randomUUID(),approvalId=randomUUID(),actionDigest='c'.repeat(64);
  const posts:unknown[]=[];let realProviders=false,pending=true;
  const server=createServer(async(req,res)=>{
    assert.equal(req.headers.authorization,'Bearer '+token);
    if(req.url==='/v1/mock/capabilities')return res.end(JSON.stringify({mode:'mock-only',realProviders}));
    if(req.url==='/v1/tasks/'+id)return res.end(JSON.stringify({task:{
      id,state:'queued',text:'private response',approval:{id:approvalId,actionDigest,expiresAt:Date.now()+30000,state:pending?'pending':'approved'},
    }}));
    assert.equal(req.url,'/v1/tasks/'+id+'/approval');assert.equal(req.method,'POST');
    const chunks:Buffer[]=[];for await(const part of req)chunks.push(Buffer.from(part));
    posts.push(JSON.parse(Buffer.concat(chunks).toString()));
    pending=false;
    res.end(JSON.stringify({task:{id,state:'queued',approval:{state:'approved'}}}));
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));});
  const port=(server.address() as {port:number}).port;
  const gate=await readMockApproval(id,token,port);
  assert.deepEqual(gate,{id,approvalId,actionDigest});
  realProviders=true;
  await assert.rejects(decideMockApproval(gate,'approve',token,port),/Not a local Mock API/);
  assert.equal(posts.length,0);
  realProviders=false;
  assert.deepEqual(await decideMockApproval(gate,'approve',token,port),{id,state:'queued',approval:'approved'});
  assert.deepEqual(posts,[{decision:'approve',approvalId,actionDigest}]);
  assert.equal(await readMockApproval(id,token,port),undefined);
});

test('editor diff review pins the displayed artifact and exposes no apply operation',async t=>{
  const {openMockDiffReview,completeMockDiffReview}=createRequire(import.meta.url)('../../helpers/vscode-preview/mock-approval.cjs');
  const id=randomUUID(),artifactId=randomUUID(),reviewId=randomUUID(),token='b'.repeat(64),actionDigest='d'.repeat(64);
  const expectedPath='/v1/tasks/'+id+'/artifacts/'+artifactId+'/mock-review';
  const got:string[]=[];
  const server=createServer(async(req,res)=>{
    assert.equal(req.headers.authorization,'Bearer '+token);
    got.push(req.url!);
    if(req.url==='/v1/mock/capabilities')return res.end(JSON.stringify({mode:'mock-only',storage:'sqlite',realProviders:false}));
    assert.ok(req.url===expectedPath||req.url===expectedPath+'/decision');
    const parts:Buffer[]=[];for await(const item of req)parts.push(Buffer.from(item));
    const body=JSON.parse(Buffer.concat(parts).toString());
    const state=req.url===expectedPath?'pending':'approved';
    if(state==='approved')assert.deepEqual(body,{reviewId,actionDigest,decision:'approved'});
    else assert.deepEqual(body,{});
    res.end(JSON.stringify({review:{id:reviewId,taskId:id,artifactId,actionDigest,state},mockOnly:true,applied:false}));
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));});
  const port=(server.address() as {port:number}).port;
  const review=await openMockDiffReview(id,artifactId,token,port);
  assert.deepEqual(await completeMockDiffReview(review,'approved',token,port),{state:'approved',applied:false});
  assert.deepEqual(got.filter(path=>path!== '/v1/mock/capabilities'),[expectedPath,expectedPath+'/decision']);
});

test('editor cancellation stays Mock and distinguishes acknowledgement from a confirmed stop',async t=>{
  const {readMockCancellation,cancelMockTask}=createRequire(import.meta.url)('../../helpers/vscode-preview/mock-approval.cjs');
  const token='a'.repeat(64),id=randomUUID(),path='/v1/tasks/'+id;
  let mode='mock-only',state='running',writes=0;
  const server=createServer(async(req,res)=>{
    assert.equal(req.headers.authorization,'Bearer '+token);
    if(req.url==='/v1/mock/capabilities')return res.end(JSON.stringify({mode,realProviders:false,driver:{cancellation:true}}));
    if(req.url===path)return res.end(JSON.stringify({task:{id,state,cancelPending:state==='running'?0:1,text:'private fixture'}}));
    assert.equal(req.url,path+'/cancel');
    assert.equal(req.method,'POST');writes++;
    for await(const chunk of req)assert.equal(String(chunk),'{}');
    state='cancel_requested';
    res.end(JSON.stringify({task:{id,state,cancelPending:1}}));
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));});
  const port=(server.address() as {port:number}).port;
  assert.deepEqual(await readMockCancellation(id,token,port),{id,state:'running',requested:false});
  mode='external';
  await assert.rejects(cancelMockTask(id,token,port),/local Mock API/);
  assert.equal(writes,0);
  mode='mock-only';
  assert.deepEqual(await cancelMockTask(id,token,port),{id,state:'cancel_requested',requested:true});
  assert.deepEqual(await cancelMockTask(id,token,port),{id,state:'cancel_requested',requested:true});
  state='cancelled';
  assert.deepEqual(await cancelMockTask(id,token,port),{id,state:'cancelled',requested:false});
  assert.equal(writes,1);
});
