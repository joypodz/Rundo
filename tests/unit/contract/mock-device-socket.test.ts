import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import {MockDevices} from '../../helpers/server/data/index.ts';
import {attachMockDeviceSocket} from '../../helpers/server/legacy-preview/mock-device-socket.ts';

const authorization='Bearer synthetic-test-only';
const who={tenant:'test',actor:'owner'};
const requestId=randomUUID();
const node={v:1,nodeId:'mock-a'} as const;

test('native Mock device websocket authenticates before upgrade and resumes a durable scoped lease', {timeout:10_000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-ws-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'devices.sqlite');
  let now=100;
  async function start(){
    const db=new MockDevices(file,()=>now);
    const server=createServer().listen(0,'127.0.0.1');
    await once(server,'listening');
    const port=(server.address() as {port:number}).port;
    const stopSocket=attachMockDeviceSocket(server,db,port,token=>token===authorization?who:undefined);
    const url='ws://127.0.0.1:'+port+'/v1/mock/devices/ws';
    let stopped=false;
    const stop=async()=>{
      if(stopped)return;
      stopped=true;stopSocket();
      await new Promise<void>((done,reject)=>server.close(error=>error?reject(error):done()));
      db.close();
    };
    t.after(stop);
    return {url,db,stop};
  }
  function upgradeStatus(url:string,headers:Record<string,string>={}){
    return new Promise<number>((resolve,reject)=>{
      const client=new WebSocket(url,{headers,handshakeTimeout:1500});
      client.once('error',reject);
      client.on('open',()=>{client.terminate();reject(new Error('unexpected successful upgrade'));});
      client.once('unexpected-response',(req,res)=>{res.resume();resolve(res.statusCode!);req.destroy();});
    });
  }
  async function connect(url:string){
    const client=new WebSocket(url,{headers:{authorization},handshakeTimeout:1500});
    t.after(()=>client.terminate());
    await once(client,'open');
    return client;
  }
  const send=async(client:WebSocket,value:unknown)=>{
    const response=once(client,'message');
    client.send(JSON.stringify(value));
    const [data]=await response;
    return JSON.parse(String(data));
  };

  const first=await start();
  assert.equal(await upgradeStatus(first.url),401);
  assert.equal(await upgradeStatus(first.url+'?token=not-allowed',{authorization}),404);
  assert.equal(await upgradeStatus(first.url,{authorization,host:'alias.invalid'}),403);
  assert.equal(await upgradeStatus(first.url,{authorization,origin:new URL(first.url).origin}),403);
  assert.equal(await upgradeStatus(first.url,{authorization,'x-forwarded-for':'127.0.0.1'}),403);
  assert.equal(await upgradeStatus(first.url,{authorization,'sec-websocket-protocol':'no-token-here'}),400);
  const client=await connect(first.url);
  assert.deepEqual(await send(client,{...node,op:'heartbeat',leaseId:requestId}),{v:1,error:'bind_required'});
  assert.deepEqual(await send(client,{...node,op:'register',requestId,userId:'injected'}),{v:1,error:'invalid_message'});
  const {leaseId}=await send(client,{...node,op:'register',requestId});
  assert.match(leaseId,/^[0-9a-f-]{36}$/);
  assert.deepEqual(await send(client,{...node,op:'status',leaseId,seq:1,state:'busy'}),{v:1,ack:1,duplicate:false});
  assert.deepEqual(first.db.request(who,{...node,op:'snapshot',leaseId}),{v:1,nextAfter:1,state:'busy'});
  const closed=once(client,'close');
  client.send(JSON.stringify({...node,nodeId:'wrong-node',op:'resume',leaseId,after:0}));
  assert.equal((await closed)[0],1008);
  await first.stop();

  const second=await start();
  const resumed=await connect(second.url);
  assert.deepEqual(await send(resumed,{...node,op:'resume',leaseId,after:0}),
    {v:1,nextAfter:1,events:[{seq:1,state:'busy'}]});
  assert.deepEqual(await send(resumed,{...node,op:'status',leaseId,seq:1,state:'busy'}),{v:1,ack:1,duplicate:true});
  assert.deepEqual(await send(resumed,{...node,op:'status',leaseId,seq:1,state:'idle'}),{v:1,error:'sequence_conflict'});
  now+=180_001;
  assert.deepEqual(await send(resumed,{...node,op:'heartbeat',leaseId}),{v:1,error:'offline'});
  const other=await connect(second.url);
  const rotated=await send(other,{...node,op:'register',requestId});
  assert.notEqual(rotated.leaseId,leaseId);
  assert.deepEqual(await send(resumed,{...node,op:'status',leaseId,seq:2,state:'idle'}),{v:1,error:'offline'});
  const oversized=once(other,'close');
  other.send('x'.repeat(16*1024+1));
  assert.equal((await oversized)[0],1009);
  const third=await connect(second.url);
  const binary=once(third,'close');
  third.send(Buffer.from('{}'));
  assert.equal((await binary)[0],1003);
  const flooded=await connect(second.url);
  const rateClose=once(flooded,'close');
  for(let i=0;i<110;i++)flooded.send('{}');
  assert.equal((await rateClose)[0],1008);
  const occupancy=[];
  for(let i=0;i<15;i++)occupancy.push(await connect(second.url));
  assert.equal(await upgradeStatus(second.url,{authorization}),503);
  const free=once(occupancy[0],'close');
  occupancy[0].close();await free;
  await connect(second.url);
  const shutdown=once(resumed,'close');
  await second.stop();await shutdown;
});
