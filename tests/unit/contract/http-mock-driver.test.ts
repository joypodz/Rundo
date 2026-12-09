import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import test from 'node:test';
import {HttpMockDriver} from '../../helpers/agent-drivers/http-mock.ts';
import {Ledger} from '../../helpers/server/data/index.ts';
import {ControlPlane} from '../../helpers/server/legacy-preview/control-plane.ts';

test('authenticated HTTP fixture drops the start acknowledgement without provoking a second start',async t=>{
  const token=randomBytes(32).toString('hex');
  const store=new Map<string,string>();
  const cancels:string[]=[];
  let starts=0,state='running';
  const server=createServer(async(req,res)=>{
    if(req.headers.authorization!=='Bearer '+token)return res.writeHead(401).end();
    try{
      const path=req.url??'';
      if(req.method==='POST'){
        const chunks:Buffer[]=[];
        for await(const bytes of req)chunks.push(bytes);
        const body=JSON.parse(Buffer.concat(chunks).toString());
        if(path==='/runs'){
          starts++;
          store.set(body.idempotencyKey,'mock-id');
          return req.socket.destroy();
        }
        if(path==='/runs/mock-id/cancel'){cancels.push(body.idempotencyKey);return res.writeHead(202).end();}
      }
      if(path.startsWith('/runs/lookup/')){
        const externalId=store.get(decodeURIComponent(path.slice('/runs/lookup/'.length)));
        if(!externalId)return res.writeHead(404).end();
        return res.end(JSON.stringify({externalId}));
      }
      if(path==='/runs/mock-id')return res.end(JSON.stringify({state}));
      return res.writeHead(404).end();
    }catch{return res.writeHead(500).end();}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  let now=Date.now();
  const ledger=new Ledger(':memory:',()=>now);
  t.after(async()=>{await new Promise<void>(r=>server.close(()=>r()));ledger.close();});
  const driver=new HttpMockDriver((server.address() as {port:number}).port,token);
  const whom={tenant:'mock',actor:'owner'};
  const plane=new ControlPlane(ledger,driver,'http-mock');
  const {task}=plane.receive(whom,{channel:'cli',installation:'test',thread:'original',messageId:'one',text:'fixture'});
  assert.equal((await plane.tick(whom,task.id))?.state,'submitting');
  now+=1000;
  assert.equal((await plane.tick(whom,task.id))?.state,'running');
  assert.equal(starts,1);
  assert.equal(await driver.lookup('missing'),undefined);
  assert.equal((await plane.cancel(whom,task.id))?.state,'cancel_requested');
  await plane.tick(whom,task.id);
  assert.deepEqual(cancels,[task.id+':cancel',task.id+':cancel']);
  state='cancelled';
  assert.equal((await plane.tick(whom,task.id))?.state,'cancelled');
  assert.equal(ledger.receipts(whom).length,1);
});

test('HTTP fixture transport rejects redirect, oversized, and schema-invalid responses',async t=>{
  let hits=0;
  const server=createServer((req,res)=>{
    hits++;
    if(req.url==='/runs/redirect')return res.writeHead(307,{location:'/should-not-hit'}).end();
    if(req.url==='/runs/large')return res.end(' '.repeat(33*1024));
    return res.end(JSON.stringify({state:'succeeded',summary:'ok',unexpected:true}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await new Promise<void>(r=>server.close(()=>r()));});
  const driver=new HttpMockDriver((server.address() as {port:number}).port,randomBytes(32).toString('hex'));
  await assert.rejects(driver.getStatus('redirect'));
  await assert.rejects(driver.getStatus('large'),/过大/);
  await assert.rejects(driver.getStatus('bad'));
  await assert.rejects(driver.getStatus('..'));
  assert.equal(hits,3);
});

test('HTTP Mock observes split SSE frames and resumes only the original execution cursor',async t=>{
  const token=randomBytes(32).toString('hex');
  const requests:string[]=[];
  const event=(id:string,seq:number,state:string)=>
    'id: '+seq+'\nevent: status\ndata: '+JSON.stringify({externalId:id,seq,state})+'\n\n';
  const server=createServer((req,res)=>{
    assert.equal(req.headers.authorization,'Bearer '+token);
    assert.equal(req.headers.accept,'text/event-stream');
    assert.equal(req.method,'GET');
    requests.push(req.url+':'+req.headers['last-event-id']);
    if(req.url==='/runs/redirect/events')return res.writeHead(307,{Location:'/must-not-follow'}).end();
    res.setHeader('Content-Type','text/event-stream');
    if(req.url==='/runs/wrong/events')return res.end(event('someone-else',1,'running'));
    if(req.headers['last-event-id']==='1')return res.end(event('fixture',2,'cancelled'));
    const data=event('fixture',1,'running');
    res.write(data.slice(0,12));res.end(data.slice(12));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
  const adapter=new HttpMockDriver((server.address() as {port:number}).port,token);
  const collect=async(id:string,after=0)=>{
    const result=[];
    for await(const item of adapter.observe(id,after))result.push(item);
    return result;
  };
  assert.deepEqual(await collect('fixture'),[{seq:1,state:'running'}]);
  assert.deepEqual(await collect('fixture',1),[{seq:2,state:'cancelled'}]);
  await assert.rejects(collect('wrong'),/格式无效/);
  await assert.rejects(collect('redirect'),/状态流不可用/);
  await assert.rejects(collect('fixture',-1),/游标无效/);
  assert.deepEqual(requests,['/runs/fixture/events:0','/runs/fixture/events:1','/runs/wrong/events:0','/runs/redirect/events:0']);
});
