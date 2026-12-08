import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import test from 'node:test';
import {mockPairCommand} from '../tests/helpers/cli/legacy-preview/commands/mock-pair.ts';

test('Mock pair CLI validates inputs before reading local credentials and never follows redirects',async t=>{
  const token='synthetic-test-only';
  let reads=0,hits=0;
  const auth=async()=>{reads++;return token;};
  let result:'valid'|'redirect'|'oversized'|'invalid'='valid';
  const id=randomUUID();
  const server=createServer(async(req,res)=>{
    hits++;
    const parts:Buffer[]=[];
    for await(const part of req)parts.push(part);
    assert.equal(req.headers.authorization,'Bearer '+token);
    assert.equal(req.url,'/v1/mock/pair');
    assert.deepEqual(JSON.parse(Buffer.concat(parts).toString()),{v:1,op:'issue',nodeId:'demo'});
    if(result==='redirect')return res.writeHead(307,{Location:'/unexpected'}).end();
    if(result==='oversized')return res.end('x'.repeat(1100));
    if(result==='invalid')return res.end(JSON.stringify({kind:'issued',challengeId:id,code:'012345',expiresAt:5,secret:token}));
    return res.end(JSON.stringify({kind:'issued',challengeId:id,code:'012345',expiresAt:5}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const port=(server.address() as {port:number}).port;
  t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
  await assert.rejects(mockPairCommand(['remote','issue','demo'],port,auth),/用法/);
  await assert.rejects(mockPairCommand(['mock','issue','../demo'],port,auth),/用法/);
  await assert.rejects(mockPairCommand(['mock','redeem','demo',id,'012345'],port,auth),/用法/);
  assert.equal(reads,0);
  assert.deepEqual(await mockPairCommand(['mock','issue','demo'],port,auth),
    {kind:'issued',challengeId:id,code:'012345',expiresAt:5,mockOnly:true});
  result='redirect';
  await assert.rejects(mockPairCommand(['mock','issue','demo'],port,auth),/无法连接/);
  result='invalid';
  await assert.rejects(mockPairCommand(['mock','issue','demo'],port,auth),/响应无效/);
  result='oversized';
  await assert.rejects(mockPairCommand(['mock','issue','demo'],port,auth),/响应无效/);
  assert.equal(hits,4);
});
