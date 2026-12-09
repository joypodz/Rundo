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
import {setTimeout as delay} from 'node:timers/promises';
import WebSocket from 'ws';

const exec=promisify(execFile);
const fixture=await mkdtemp(join(tmpdir(),'rundo-device-tls-'));
const entry=fileURLToPath(new URL('../tests/helpers/rundo-preview-cli.ts',import.meta.url));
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
  RUNDO_PREVIEW_TOKEN:token,RUNDO_MOCK_DEVICE_WS:'1',RUNDO_MOCK_REQUIRE_PAIRING:'1',RUNDO_MOCK_DEVICE_TLS_PORT:String(tlsPort)};
const serverEnv={...base,RUNDO_MOCK_DEVICE_TLS_CERT_FILE:certFile,RUNDO_MOCK_DEVICE_TLS_KEY_FILE:keyFile};
const endpoint='/v1/mock/devices/ws',url='wss://127.0.0.1:'+tlsPort+endpoint;
let server:ReturnType<typeof spawn>|undefined,exited:Promise<unknown[]>|undefined;
async function start(env:NodeJS.ProcessEnv=serverEnv){
  server=spawn(process.execPath,[entry,'up','--local'],{env,stdio:['ignore','pipe','pipe']});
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
  const pair=async(nodeId:string)=>{
    const issued=JSON.parse((await run(base,'pair','mock','issue',nodeId)).stdout);
    const child=spawn(process.execPath,[entry,'pair','mock','redeem',nodeId,issued.challengeId,'--code-stdin'],{
      env:base,stdio:['pipe','ignore','ignore'],
    });
    child.stdin.end(issued.code+'\n');
    assert.deepEqual(await once(child,'exit',{signal:AbortSignal.timeout(5000)}),[0,null]);
  };
  await chmod(keyFile,0o644);
  await assert.rejects(run(serverEnv,'up','--local'),/私有普通文件/);
  await chmod(keyFile,0o600);
  const occupied=createServer().listen(tlsPort,'127.0.0.1');
  await once(occupied,'listening');
  try{
    await assert.rejects(run(serverEnv,'up','--local'),/不会降级到明文/);
    await assert.rejects(fetch('http://127.0.0.1:'+httpPort+'/health',{signal:AbortSignal.timeout(1500)}));
  }finally{await new Promise<void>(resolve=>occupied.close(()=>resolve()));}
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
  await pair('cli-fixture');
  const cli=await run({...base,RUNDO_MOCK_DEVICE_TLS_CA_FILE:certFile},'device','mock','cli-fixture','idle','busy');
  assert.deepEqual(JSON.parse(cli.stdout),{nodeId:'cli-fixture',acknowledged:2,mockOnly:true});
  const first=connect(url,cert);
  await once(first,'open');
  const node={v:1,nodeId:'tls-fixture'};
  await pair(node.nodeId);
  const {leaseId}=await round(first,{...node,op:'register',requestId:randomUUID()});
  assert.match(leaseId,/^[0-9a-f-]{36}$/);
  assert.deepEqual(await round(first,{...node,leaseId,op:'status',seq:1,state:'busy'}),{v:1,ack:1,duplicate:false});
  await stop();
  await start();
  const second=connect(url,cert);
  await once(second,'open');
  assert.deepEqual(await round(second,{...node,leaseId,op:'resume',after:0}),
    {v:1,nextAfter:1,events:[{seq:1,state:'busy'}]});
  const revoked=await run(base,'pair','mock','revoke',node.nodeId);
  assert.deepEqual(JSON.parse(revoked.stdout),{kind:'revoked',revoked:true,mockOnly:true});
  assert.deepEqual(await round(second,{...node,leaseId,op:'heartbeat'}),{v:1,error:'unpaired'});
  await pair(node.nodeId);
  assert.deepEqual(await round(second,{...node,leaseId,op:'resume',after:0}),{v:1,error:'offline'});
  const third=connect(url,cert);
  await once(third,'open');
  assert.notEqual((await round(third,{...node,op:'register',requestId:randomUUID()})).leaseId,leaseId);
  await stop();
  const wrongCert=join(fixture,'wrong.pem'),wrongKey=join(fixture,'wrong.key');
  await exec('openssl',['req','-new','-x509','-newkey','rsa:2048','-nodes','-subj','/CN=wrong.local',
    '-addext','subjectAltName=IP:127.0.0.2','-days','1','-keyout',wrongKey,'-out',wrongCert],
    {timeout:5000,env:{PATH:process.env.PATH}});
  await chmod(wrongKey,0o600);
  await start({...serverEnv,RUNDO_MOCK_DEVICE_TLS_CERT_FILE:wrongCert,RUNDO_MOCK_DEVICE_TLS_KEY_FILE:wrongKey});
  const wrongIdentity=connect(url,await readFile(wrongCert));
  await assert.rejects(once(wrongIdentity,'open'),error=>(error as {code?:string}).code==='ERR_TLS_CERT_ALTNAME_INVALID');
  await assert.rejects(run({...base,RUNDO_MOCK_DEVICE_TLS_CA_FILE:wrongCert,NODE_TLS_REJECT_UNAUTHORIZED:'0'},
    'device','mock','cli-fixture','idle'),/身份验证失败/);
  await stop();
  await assert.rejects(run({...base,RUNDO_MOCK_DEVICE_TLS_PORT:undefined,RUNDO_MOCK_DEVICE_REQUIRE_GRANT:'1'},
    'up','--local'),/要求本机 WSS/);
  await start({...serverEnv,RUNDO_MOCK_DEVICE_REQUIRE_GRANT:'1'});
  assert.equal(await refused(url,cert),401); // Preview bearer cannot act as a device in grant-only mode.
  const grantNode={v:1,nodeId:'grant-fixture'};
  await pair(grantNode.nodeId);
  const issueGrant=async(nodeId:string)=>JSON.parse((await run(base,'pair','mock','grant',nodeId)).stdout).token as string;
  const firstGrant=await issueGrant(grantNode.nodeId);
  assert.match(firstGrant,/^rdm1\./);
  assert.equal((await fetch('http://127.0.0.1:'+httpPort+'/v1/mock/capabilities',{
    headers:{authorization:'Bearer '+firstGrant},signal:AbortSignal.timeout(1000),
  })).status,401); // Device bearer cannot authorize admin APIs.
  const mismatched=connect(url,cert,'Bearer '+firstGrant);
  await once(mismatched,'open');
  const mismatchClosed=once(mismatched,'close');
  mismatched.send(JSON.stringify({...grantNode,nodeId:'another-node',op:'register',requestId:randomUUID()}));
  assert.equal((await mismatchClosed)[0],1008);
  const scoped=connect(url,cert,'Bearer '+firstGrant);await once(scoped,'open');
  const original=(await round(scoped,{...grantNode,op:'register',requestId:randomUUID()})).leaseId;
  const rotated=await issueGrant(grantNode.nodeId);
  assert.equal(await refused(url,cert,'Bearer '+firstGrant),401);
  const rotatedClosed=once(scoped,'close');
  scoped.send(JSON.stringify({...grantNode,leaseId:original,op:'heartbeat'}));
  assert.equal((await rotatedClosed)[0],1008);
  const renewed=connect(url,cert,'Bearer '+rotated);await once(renewed,'open');
  assert.deepEqual(await round(renewed,{...grantNode,op:'resume',leaseId:original,after:0}),{v:1,nextAfter:0,events:[]});
  const cliNode='dedicated-cli-fixture';
  await pair(cliNode);
  const cliGrant=await issueGrant(cliNode);
  const grantCli=await run({...base,RUNDO_MOCK_DEVICE_TLS_CA_FILE:certFile,RUNDO_MOCK_DEVICE_GRANT:cliGrant,
    RUNDO_PREVIEW_TOKEN:undefined},'device','mock',cliNode,'idle');
  assert.deepEqual(JSON.parse(grantCli.stdout),{nodeId:cliNode,acknowledged:1,mockOnly:true});
  const workerNode='bounded-worker-fixture';
  await pair(workerNode);
  const workerGrant=await issueGrant(workerNode);
  const worker=run({...base,RUNDO_MOCK_DEVICE_TLS_CA_FILE:certFile,RUNDO_MOCK_DEVICE_GRANT:workerGrant,
    RUNDO_PREVIEW_TOKEN:undefined},'device','worker',workerNode,'4');
  void worker.catch(()=>{});
  const admin=(path:string,payload?:object)=>fetch('http://127.0.0.1:'+httpPort+path,{
    method:payload?'POST':'GET',signal:AbortSignal.timeout(2000),redirect:'error',
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:payload?JSON.stringify(payload):undefined,
  });
  let idle=false;
  for(let i=0;i<40&&!idle;i++){
    const route=await admin('/v1/mock/route',{execution:'local',nodeId:workerNode});
    idle=route.ok;await route.body?.cancel();if(!idle)await delay(35);
  }
  assert.equal(idle,true);
  const task=await admin('/v1/tasks',{channel:'web',installation:'preview',thread:'device-proof',
    messageId:randomUUID(),text:'private synthetic worker input'});
  assert.equal(task.status,201);
  const {task:{id:taskId}}=await task.json() as {task:{id:string}};
  const handoff=await admin('/v1/mock/device-offers',{v:1,nodeId:workerNode,requestId:randomUUID(),taskId});
  assert.equal(handoff.status,201);
  const {id:offerId,expiresAt}=await handoff.json() as {id:string;expiresAt:number};
  assert.deepEqual(JSON.parse((await worker).stdout),{nodeId:workerNode,offerId,state:'finished',mockOnly:true});
  assert.deepEqual(await (await admin('/v1/mock/device-offers/'+offerId+'/events')).json(),
    {mockOnly:true,state:'finished',expiresAt,events:[{seq:1,checkpoint:'started'},{seq:2,checkpoint:'finished'}]});
  await run(base,'pair','mock','revoke',grantNode.nodeId);
  assert.equal(await refused(url,cert,'Bearer '+rotated),401);
  console.log('Mock WSS 本机进程验收通过：证书不降级、原租约续传、专用令牌限定节点且可轮换或撤销。');
}finally{
  for(const client of clients)client.terminate();
  try{await stop();}finally{await rm(fixture,{recursive:true,force:true});}
}
