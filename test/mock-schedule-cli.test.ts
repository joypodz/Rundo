import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import test from 'node:test';
import {mockScheduleCommand} from '../tests/helpers/cli/legacy-preview/commands/mock-schedule.ts';

test('schedule mock CLI fixes readonly input and only returns strict scoped metadata',async t=>{
  const request=randomUUID(),secret='local-fixture-authorization';
  const metadata={id:randomUUID(),mode:'readonly',intervalSeconds:5,maxRuns:1,issuedRuns:0,
    state:'scheduled',nextAt:9000,lastTaskId:null};
  let calls=0,reads=0,fault:'none'|'payload'|'redirect'='none';
  const token=async()=>{reads++;return secret;};
  const server=createServer(async(req,res)=>{
    calls++;
    assert.equal(req.headers.authorization,'Bearer '+secret);
    const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(chunk);
    if(req.method==='POST'){
      assert.equal(req.url,'/v1/mock/schedules');
      assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()),{
        requestId:request,mode:'readonly',prompt:'private synthetic prompt',intervalSeconds:5,maxRuns:1,
      });
      return res.end(JSON.stringify({schedule:metadata,duplicate:false}));
    }
    assert.equal(req.url,'/v1/mock/schedules');
    if(fault==='redirect')return res.writeHead(307,{Location:'/must-not-follow'}).end();
    const item=fault==='payload'?{...metadata,prompt:'do not print'}:metadata;
    return res.end(JSON.stringify({schedules:[item]}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
  const port=(server.address() as {port:number}).port;
  await assert.rejects(mockScheduleCommand(['real','list'],port,token),/用法/);
  await assert.rejects(mockScheduleCommand(['mock','stop','../outside'],port,token),/用法/);
  await assert.rejects(mockScheduleCommand(['mock','add',request,'01','1','--','fixture'],port,token),/用法/);
  assert.equal(reads,0);
  assert.deepEqual(await mockScheduleCommand(['mock','add',request,'5','1','--','private synthetic prompt'],port,token),
    {schedule:metadata,duplicate:false});
  assert.deepEqual(await mockScheduleCommand(['mock','list'],port,token),{schedules:[metadata]});
  fault='payload';
  await assert.rejects(mockScheduleCommand(['mock','list'],port,token),/响应无效/);
  fault='redirect';
  await assert.rejects(mockScheduleCommand(['mock','list'],port,token),/无法连接/);
  assert.equal(calls,4);
});
