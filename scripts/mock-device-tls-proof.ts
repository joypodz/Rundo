import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {chmod,mkdtemp,readFile,rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import WebSocket from 'ws';

const exec=promisify(execFile);
const fixture=await mkdtemp(join(tmpdir(),'rundo-device-tls-'));
const entry=fileURLToPath(new URL('./rundo.ts',import.meta.url));
const clients:WebSocket[]=[];
const reserves=[createServer(),createServer()];
const [httpPort,tlsPort]=await Promise.all(reserves.map(async reservation=>{
  await once(reservation.listen(0,'127.0.0.1'),'listening');
  return (reservation.address() as {port:number}).port;
}));
await Promise.all(reserves.map(reservation=>new Promise<void>(resolve=>reservation.close(()=>resolve()))));
const certFile=join(fixture,'fixture.pem'),keyFile=join(fixture,'fixture.key');
const token=randomBytes(32).toString('hex');
const base:NodeJS.ProcessEnv={PATH:'/usr/bin:/bin',HOME:fixture,PORT:String(httpPort),RUNDO_DATA_DIR:join(fixture,'state'),
  RUNDO_PREVIEW_TOKEN:token,RUNDO_MOCK_DEVICE_WS:'1',RUNDO_MOCK_DEVICE_TLS_PORT:String(tlsPort)};
const serverEnv={...base,RUNDO_MOCK_DEVICE_TLS_CERT_FILE:certFile,RUNDO_MOCK_DEVICE_TLS_KEY_FILE:keyFile};
const endpoint='/v1/mock/devices/ws',url='wss://127.0.0.1:'+tlsPort+endpoint;
let server:ReturnType<typeof spawn>|undefined,exited:Promise<unknown[]>|undefined;
async function start(){
  server=spawn(process.execPath,[entry,'up','--local'],{env:serverEnv,stdio:['ignore','pipe','pipe']});
  exited=once(server,'exit');
  await new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Rundo WSS startup timed out')),5000);
    server!.once('exit',code=>{clearTimeout(timer);reject(Error('Rundo WSS startup exited: '+code));});
    server!.stdout!.on('data',bytes=>{if(String(bytes).includes('API ready')){clearTimeout(timer);resolve();}});
  });
}
async function stop(){
  if(!server||!exited)return;
  const timer=setTimeout(()=>server?.kill('SIGKILL'),2500);
  try{
    server.kill('SIGTERM');
    assert.deepEqual(await exited,[0,null]);
  }finally{clearTimeout(timer);server=undefined;exited=undefined;}
}
function connect(address:string,ca?:Buffer|Buffer[],authorization='Bearer '+token){
  const client=new WebSocket(address,{ca,headers:{authorization},handshakeTimeout:1500});
  clients.push(client);
  return client;
}
const refused=async(address:string,ca?:Buffer,authorization?:string)=>new Promise<number>((resolve,reject)=>{
  const client=connect(address,ca,authorization);
  client.once('error',reject);
  client.once('open',()=>reject(Error('unexpected upgrade')));
  client.once('unexpected-response',(request,response)=>{
    response.resume();resolve(response.statusCode!);request.destroy();
  });
});
const round=async(client:WebSocket,value:object)=>{
  const reply=once(client,'message',{signal:AbortSignal.timeout(1500)});
  client.send(JSON.stringify(value));
  return JSON.parse(String((await reply)[0]));
};
try{
  await exec('openssl',['req','-new','-x509','-newkey','rsa:2048','-nodes','-subj','/CN=localhost',
    '-addext','subjectAltName=IP:127.0.0.1','-days','1','-keyout',keyFile,'-out',certFile],
    {timeout:5000,env:{PATH:process.env.PATH}});
  const run=(env:NodeJS.ProcessEnv,...args:string[])=>exec(process.execPath,[entry,...args],{env,timeout:5000});
  await chmod(keyFile,0o644);
  await assert.rejects(run(serverEnv,'up','--local'),/私有普通文件/);
  await chmod(keyFile,0o600);
  await start();
  const health=await fetch('http://127.0.0.1:'+httpPort+'/health',{signal:AbortSignal.timeout(1500)});
  assert.deepEqual(await health.json(),{ok:true,mode:'mock'});
  assert.equal(await refused('ws://127.0.0.1:'+httpPort+endpoint),404);
  const cert=await readFile(certFile);
  const untrusted=connect(url,[]);
  await assert.rejects(once(untrusted,'open'),error=>{
    const code=(error as {code?:string}).code;
    return code==='DEPTH_ZERO_SELF_SIGNED_CERT'||code==='SELF_SIGNED_CERT_IN_CHAIN';
  });
  assert.equal(await refused(url,cert,'Bearer wrong-fixture'),401);
  assert.equal(await refused('wss://127.0.0.1:'+tlsPort+'/health',cert),404);
  await assert.rejects(run(base,'device','mock','cli-fixture','idle'),/明确提供受信 CA 文件/);
  const cli=await run({...base,RUNDO_MOCK_DEVICE_TLS_CA_FILE:certFile},'device','mock','cli-fixture','idle','busy');
  assert.deepEqual(JSON.parse(cli.stdout),{nodeId:'cli-fixture',acknowledged:2,mockOnly:true});
  const first=connect(url,cert);
  await once(first,'open');
  const node={v:1,nodeId:'tls-fixture'};
  const {leaseId}=await round(first,{...node,op:'register',requestId:randomUUID()});
  assert.match(leaseId,/^[0-9a-f-]{36}$/);
  assert.deepEqual(await round(first,{...node,leaseId,op:'status',seq:1,state:'busy'}),{v:1,ack:1,duplicate:false});
  await stop();
  await start();
  const second=connect(url,cert);
  await once(second,'open');
  assert.deepEqual(await round(second,{...node,leaseId,op:'resume',after:0}),
    {v:1,nextAfter:1,events:[{seq:1,state:'busy'}]});
  console.log('Mock WSS 本机进程验收通过：CLI 证书信任、令牌、无明文入口、重启后原租约续传。');
}finally{
  for(const client of clients)client.terminate();
  try{await stop();}finally{await rm(fixture,{recursive:true,force:true});}
}
