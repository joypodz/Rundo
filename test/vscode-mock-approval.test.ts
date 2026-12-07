import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import test from 'node:test';

const {readMockApproval,decideMockApproval}=createRequire(import.meta.url)('../extensions/vscode/mock-approval.cjs');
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
