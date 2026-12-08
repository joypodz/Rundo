import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {PassThrough} from 'node:stream';
import test from 'node:test';
import {CodexMockDriver} from '../packages/agent-drivers/src/codex-mock-driver.ts';
import {JsonLineRpc} from '../packages/agent-drivers/src/json-line-rpc.ts';
import {inspectCodexHandshake} from '../packages/agent-drivers/src/codex-probe.ts';
import {ControlPlane} from '../apps/server/src/control-plane.ts';
import {makeApp} from '../apps/server/src/app.ts';
import {Ledger,type Task} from '../packages/db/src/index.ts';
import {WebChannelSource} from '../packages/protocol/src/index.ts';

const owner={tenant:'fixture',actor:'owner'},driverId='codex-mock-proof';
const providerPrivate='fixture-secret-not-for-web';
function fixture(options:{loseTurn?:boolean;loseInterrupt?:boolean}={}){
  const methods:string[]=[];
  const threadId=randomUUID(),turnId=randomUUID();
  let status='inProgress',malformed=false;
  const driver=new CodexMockDriver('/fixture/workspace',observe=>{
    const toDriver=new PassThrough(),fromDriver=new PassThrough();
    const rpc=new JsonLineRpc(toDriver,fromDriver,'codex-app-server',observe);
    fromDriver.on('data',chunk=>{
      const frame=JSON.parse(String(chunk)) as {id?:number;method:string;params:Record<string,unknown>};
      methods.push(frame.method);
      const {id,params}=frame;
      const reply=(result:unknown)=>toDriver.write(JSON.stringify({id,result})+'\n');
      const fail=()=>toDriver.write(JSON.stringify({id,error:{code:-32000,message:providerPrivate}})+'\n');
      switch(frame.method){
        case 'initialize':reply({platformFamily:'fixture',platformOs:'fixture',userAgent:'rundo-fixture'});break;
        case 'initialized':break;
        case 'thread/start':
          assert.deepEqual(params,{cwd:'/fixture/workspace',ephemeral:true,approvalPolicy:'never',sandbox:'read-only'});
          reply({cwd:params.cwd,thread:{id:threadId,cwd:params.cwd,ephemeral:true,path:null},
            approvalPolicy:'never',sandbox:{type:'readOnly',networkAccess:false}});
          break;
        case 'turn/start':
          assert.deepEqual(params.sandboxPolicy,{type:'readOnly',networkAccess:false});
          assert.equal(params.threadId,threadId);
          if(!options.loseTurn)reply({turn:{id:turnId,status,items:[providerPrivate]}});
          break;
        case 'thread/turns/list':
          assert.deepEqual(params,{threadId,limit:3,sortDirection:'desc',itemsView:'notLoaded'});
          reply({data:[{id:malformed?randomUUID():turnId,status,items:[providerPrivate]}]});
          break;
        case 'turn/interrupt':
          assert.deepEqual(params,{threadId,turnId});
          if(options.loseInterrupt)fail();else reply({});
          break;
        default:assert.fail('Unexpected synthetic RPC command');
      }
    });
    const handshake=inspectCodexHandshake(rpc);
    return {kind:'synthetic-codex-wire',async invoke(method,params){await handshake;return rpc.invoke(method,params,100);},
      close(){rpc.close();}};
  });
  return {driver,methods,threadId,turnId,complete(next:string){status=next;},wrongTurn(value:boolean){malformed=value;}};
}

test('synthetic Codex wire follows actual loopback Web approval and waits for matched cancel confirmation',async t=>{
  let now=1_000;
  const ledger=new Ledger(':memory:',()=>now),probe=fixture({loseInterrupt:true});
  const plane=new ControlPlane(ledger,probe.driver,driverId,()=>60_000);
  const app=makeApp(plane,request=>{
    const token=request.headers.get('authorization');
    return token==='Fixture'?owner:token==='Other'?{...owner,actor:'other'}:undefined;
  });
  const server=createServer(async(req,res)=>{
    try{
      const data=[];
      for await(const chunk of req)data.push(Buffer.from(chunk));
      const headers=new Headers();
      for(const [name,value] of Object.entries(req.headers))if(typeof value==='string')headers.set(name,value);
      const response=await app.fetch(new Request('http://127.0.0.1'+req.url,{
        method:req.method,headers,body:data.length?Buffer.concat(data):undefined,
      }));
      res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
    }catch{res.writeHead(500);res.end();}
  });
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  t.after(async()=>{
    server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
    probe.driver.close();ledger.close();
  });
  const address=server.address();
  if(!address||typeof address==='string')assert.fail();
  const request=(path:string,body?:unknown,authorization='Fixture')=>fetch('http://127.0.0.1:'+address.port+path,{
    method:body===undefined?'GET':'POST',headers:{authorization,'content-type':'application/json'},redirect:'error',
    body:body===undefined?undefined:JSON.stringify(body),
  });
  assert.match(await (await request('/web')).text(),/Web Channel/);
  const intake=await request('/v1/tasks',{...WebChannelSource,messageId:randomUUID(),text:'synthetic only'});
  assert.equal(intake.status,201);
  const {task}=await intake.json() as {task:Task};
  const target='/v1/tasks/'+task.id;
  assert.equal((await request(target,undefined,'Other')).status,404);
  assert.equal((await plane.tick(owner,task.id))?.state,'queued');
  assert.equal(probe.methods.length,0);
  const gate=task.approval!;
  assert.equal((await request(target+'/approval',{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'})).status,200);
  const started=await plane.tick(owner,task.id);
  assert.equal(started?.state,'running');
  assert.notEqual(started?.externalId,probe.turnId);
  assert.equal((await (await request(target+'/cancel',{})).json() as {task:Task}).task.state,'cancel_requested');
  assert.equal((await plane.tick(owner,task.id))?.state,'cancel_requested');
  assert.equal(probe.methods.filter(x=>x==='turn/interrupt').length,1);
  probe.complete('interrupted');probe.wrongTurn(true);
  await assert.rejects(probe.driver.getStatus(started!.externalId!),/未得到确认/);
  assert.equal(ledger.get(owner,task.id)?.state,'cancel_requested');
  probe.wrongTurn(false);
  now+=10_000;
  assert.equal((await plane.tick(owner,task.id))?.state,'cancelled');
  const trace=await (await request(target+'/trace')).text();
  assert.match(trace,/cancelled/);
  assert.doesNotMatch(trace,new RegExp([providerPrivate,probe.threadId,probe.turnId].join('|')));
  assert.equal(probe.methods.filter(x=>x==='turn/start').length,1);
});

test('Codex start acknowledgement loss never starts a second turn or invents a recovery handle',async t=>{
  const probe=fixture({loseTurn:true});
  t.after(()=>probe.driver.close());
  const id=randomUUID(),key=id+':start',attempt={runId:id,idempotencyKey:key,prompt:'fixture'};
  await assert.rejects(probe.driver.start(attempt),/未得到确认/);
  assert.equal(await probe.driver.lookup(key),undefined);
  await assert.rejects(probe.driver.start(attempt),/未得到确认/);
  assert.equal(probe.methods.filter(x=>x==='turn/start').length,1);
  const fresh=fixture();t.after(()=>fresh.driver.close());
  assert.equal(await fresh.driver.lookup(key),undefined);
  assert.equal(fresh.methods.length,0);
});

test('worker finds a previously observed Codex acknowledgement instead of replaying a lost local attach',async t=>{
  let now=1_000;
  const probe=fixture(),ledger=new Ledger(':memory:',()=>now);
  t.after(()=>{probe.driver.close();ledger.close();});
  const invoke=probe.driver.start.bind(probe.driver);
  // The wire acknowledgement was validated; only the local handoff to the ledger is lost.
  probe.driver.start=async request=>{await invoke(request);throw Error('fixture local attach lost');};
  const plane=new ControlPlane(ledger,probe.driver,driverId);
  const {task}=plane.receive(owner,{...WebChannelSource,messageId:randomUUID(),text:'fixture second path'});
  assert.equal((await plane.tick(owner,task.id))?.state,'submitting');
  assert.equal(ledger.get(owner,task.id)?.externalId,null);
  now+=10_000;
  assert.equal((await plane.tick(owner,task.id))?.state,'running');
  const more=await probe.driver.lookup(task.id+':start');
  assert.equal(ledger.get(owner,task.id)?.externalId,more?.externalId);
  probe.complete('completed');
  const ended=await plane.tick(owner,task.id);
  assert.equal(ended?.state,'succeeded');
  assert.equal(ended?.summary,'模拟 Codex 已确认完成。');
  assert.equal(probe.methods.filter(x=>x==='turn/start').length,1);
});
