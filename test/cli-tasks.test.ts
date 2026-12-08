import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { makeApp } from '../tests/helpers/server/legacy-preview/app.ts';
import { ControlPlane } from '../tests/helpers/server/legacy-preview/control-plane.ts';
import { MockDriver } from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import { Ledger } from '../packages/db/src/index.ts';

const cli=fileURLToPath(new URL('../tests/helpers/cli/legacy-preview/main.ts',import.meta.url));
const runFile=promisify(execFile);
const owner={tenant:'test',actor:'owner'};

test('CLI over loopback creates scoped children and makes independent approval decisions',async t=>{
  const ledger=new Ledger(':memory:');
  const driver=new MockDriver(),plane=new ControlPlane(ledger,driver,'mock',()=>60_000,true);
  const token=randomBytes(32).toString('hex');
  const app=makeApp(plane,req=>req.headers.get('authorization')==='Bearer '+token?owner:undefined);
  const server=createServer(async (req,res)=>{
    try{
      const chunks:Buffer[]=[];
      for await(const value of req)chunks.push(value);
      const body=Buffer.concat(chunks);
      const headers=new Headers();
      for(const [k,v] of Object.entries(req.headers))if(typeof v==='string')headers.set(k,v);
      const result=await app.request(req.url??'/',{method:req.method,headers,body:body.length?new Uint8Array(body):undefined});
      res.writeHead(result.status,Object.fromEntries(result.headers));
      res.end(await result.text());
    }catch{res.writeHead(500).end();}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));ledger.close();});
  const port=(server.address() as {port:number}).port;
  const env={...process.env,PORT:String(port),RUNDO_PREVIEW_TOKEN:token};
  const run=async(...args:string[])=>JSON.parse((await runFile(process.execPath,[cli,...args],{env,timeout:5000})).stdout);
  const {task:root}=await run('submit','root');
  assert.equal(root.approval.state,'pending');
  assert.equal((await run('approve',root.id)).task.approval.state,'approved');
  await plane.tick(owner,root.id);
  const child=await run('spawn',root.id,'request-1','child prompt');
  assert.deepEqual(await run('spawn',root.id,'request-1','child prompt'),{id:child.id,duplicate:true});
  const siblings=await run('children',root.id);
  assert.deepEqual(siblings.children,[{id:child.id,depth:1,state:'queued',approvalState:'pending'}]);
  assert.deepEqual(await run('tree',root.id),{nodes:[
    {id:root.id,parentId:null,depth:0,state:'running',approvalState:'approved'},
    {id:child.id,parentId:root.id,depth:1,state:'queued',approvalState:'pending'},
  ]});
  assert.equal((await run('reject',child.id)).task.state,'cancelled');
  assert.equal((await run('status',child.id)).task.approval.state,'rejected');
  const file=ledger.writeMockArtifact(owner,root.id,{requestId:randomUUID(),name:'file.txt',text:'private fixture'})!;
  await assert.rejects(run('spawn',root.id,'files','--artifact',file.ref,'missing-separator'));
  const linked=await run('spawn',root.id,'files','--artifact',file.ref,'--','use approved reference');
  assert.deepEqual(await run('inputs',linked.id),{inputs:[{ref:file.ref,name:'file.txt',bytes:15}]});
  assert.equal((await run('status',linked.id)).task.approval.state,'pending');
  assert.equal(driver.starts,1);
  await assert.rejects(run('approve',child.id));
  await assert.rejects(run('approve','..'));
});

test('CLI never forwards an approval request when task identity changes or a redirect is returned',async t=>{
  let hits=0;
  const server=createServer((req,res)=>{
    hits++;
    if(req.url==='/v1/tasks/redirect')return res.writeHead(307,{location:'/unexpected'}).end();
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify({task:{id:'different',approval:{id:'other',actionDigest:'0'.repeat(64)}}}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));});
  const port=(server.address() as {port:number}).port;
  const env={...process.env,PORT:String(port),RUNDO_PREVIEW_TOKEN:randomBytes(32).toString('hex')};
  await assert.rejects(runFile(process.execPath,[cli,'approve','mismatch'],{env,timeout:5000}),/未找到该任务/);
  await assert.rejects(runFile(process.execPath,[cli,'approve','redirect'],{env,timeout:5000}));
  assert.equal(hits,2);
});
