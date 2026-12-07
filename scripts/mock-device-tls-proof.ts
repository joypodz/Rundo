import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {createServer} from 'node:https';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import WebSocket from 'ws';
import {attachMockDeviceSocket} from '../apps/server/src/mock-device-socket.ts';
import {MockDevices} from '../packages/db/src/index.ts';

const home=await mkdtemp(join(tmpdir(),'rundo-device-tls-'));
try{
  const certFile=join(home,'fixture.pem'),keyFile=join(home,'fixture.key');
  await promisify(execFile)('/usr/bin/openssl',['req','-new','-x509','-newkey','rsa:2048','-nodes',
    '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-days','1',
    '-keyout',keyFile,'-out',certFile],{timeout:5000,env:{PATH:'/usr/bin:/bin'}});
  const cert=await readFile(certFile),key=await readFile(keyFile);
  const server=createServer({cert,key,minVersion:'TLSv1.2'}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=(server.address() as {port:number}).port;
  const token='Bearer '+randomBytes(32).toString('hex');
  const db=new MockDevices(':memory:');
  const detach=attachMockDeviceSocket(server,db,port,raw=>raw===token?{tenant:'fixture',actor:'owner'}:undefined);
  const url='wss://127.0.0.1:'+port+'/v1/mock/devices/ws';
  const clients:WebSocket[]=[];
  const connect=(ca:Buffer|Buffer[],authorization:string)=>{
    const client=new WebSocket(url,{ca,headers:{authorization},handshakeTimeout:1500});
    clients.push(client);
    return client;
  };
  const round=async(client:WebSocket,value:object)=>{
    const message=once(client,'message');
    client.send(JSON.stringify(value));
    return JSON.parse(String((await message)[0]));
  };
  try{
    const untrusted=connect([],token);
    await assert.rejects(once(untrusted,'open'),error=>{
      const code=(error as {code?:string}).code;
      return code==='DEPTH_ZERO_SELF_SIGNED_CERT'||code==='SELF_SIGNED_CERT_IN_CHAIN';
    });
    await new Promise<void>((resolve,reject)=>{
      const wrong=connect(cert,'Bearer wrong-fixture');
      wrong.once('error',reject);
      wrong.once('open',()=>reject(Error('unexpected authorization')));
      wrong.once('unexpected-response',(request,response)=>{
        response.resume();
        if(response.statusCode===401)resolve();else reject(Error('expected HTTP 401'));
        request.destroy();
      });
    });
    const first=connect(cert,token);
    await once(first,'open');
    const node={v:1,nodeId:'tls-fixture'};
    const {leaseId}=await round(first,{...node,op:'register',requestId:randomUUID()});
    assert.match(leaseId,/^[0-9a-f-]{36}$/);
    assert.deepEqual(await round(first,{...node,leaseId,op:'status',seq:1,state:'busy'}),{v:1,ack:1,duplicate:false});
    const closed=once(first,'close');first.close();await closed;
    const second=connect(cert,token);
    await once(second,'open');
    assert.deepEqual(await round(second,{...node,leaseId,op:'resume',after:0}),
      {v:1,nextAfter:1,events:[{seq:1,state:'busy'}]});
    console.log('加密回环 Mock WebSocket 验收通过：证书信任、令牌鉴权与原租约续传。未配置公网端点。');
  }finally{
    for(const client of clients)client.terminate();
    detach();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    db.close();
  }
}finally{await rm(home,{recursive:true,force:true});}
