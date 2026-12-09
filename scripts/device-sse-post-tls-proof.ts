import assert from 'node:assert/strict';
import {execFile,spawn,type ChildProcess} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {EventEmitter,once} from 'node:events';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:https';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {runDeviceRelay} from '../apps/cli/src/daemon/device-relay-command.ts';
import {serveHttp} from '../apps/server/src/gateway/listen-http.ts';
import {createRuntimeApp} from '../apps/server/src/runtime/app.ts';

if(process.argv[2]==='--fixture-relay'){
  const config=process.argv[3],ownerToken=process.env.RUNDO_PROOF_LOCAL_OWNER;
  assert.ok(config&&ownerToken&&process.argv.length===4);
  console.log(JSON.stringify(await runDeviceRelay(config,ownerToken)));
}else{
  assert.equal(process.argv.length,2);
  await proof();
}

async function proof(){
  const base=await realpath(await mkdtemp(join(tmpdir(),'rundo-device-sse-')));
  const localHome=join(base,'home');
  const cert=join(base,'fixture.pem'),key=join(base,'fixture.key');
  const owner={tenant:'fixture',actor:'owner'},localOwnerToken=randomBytes(32).toString('hex'),
    relayOwnerToken=randomBytes(32).toString('hex');
  const relayDb=new DatabaseSync(':memory:'),localDb=new DatabaseSync(':memory:');
  const hooks={async bind(){return undefined;},onText(){}};
  const relay=createRuntimeApp({db:relayDb,owner,ownerToken:relayOwnerToken,driverId:'local-acp',enableTunnel:true,hooks});
  const local=createRuntimeApp({db:localDb,owner,ownerToken:localOwnerToken,driverId:'local-acp',hooks});
  let child:ChildProcess|undefined;
  const closers:Array<()=>Promise<void>>=[];
  try{
    await mkdir(localHome,{mode:0o700});
    await promisify(execFile)('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','1',
      '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-out',cert,'-keyout',key],{timeout:5000});
    const termination=AbortSignal.timeout(12_000);
    const receipts=new EventEmitter();
    const posted:string[]=[];let didDrop=false,cancellations=0;
    const tls=serveHttp({hostname:'127.0.0.1',port:0,async fetch(request){
      const eventPost=request.method==='POST'&&new URL(request.url).pathname==='/api/tunnel/events';
      const raw=eventPost?await request.clone().text():undefined;
      const response=await relay.app.fetch(request);
      if(eventPost&&response.ok){
        // Capture the receiver's timestamp once its production handler has durably accepted the batch.
        const at=performance.now();
        const {acceptedThrough}=await response.clone().json() as {acceptedThrough:number};
        posted.push(raw!);
        if(!didDrop){didDrop=true;receipts.emit('dropped',acceptedThrough,at);return new Response(null,{status:503});}
        receipts.emit('accepted',acceptedThrough,at);
      }
      return response;
    },createServer,
      serverOptions:{cert:await readFile(cert),key:await readFile(key)}});
    const daemon=serveHttp({hostname:'127.0.0.1',port:0,fetch(request){
      if(request.method==='POST'&&new URL(request.url).pathname.endsWith('/cancel'))cancellations++;
      return local.app.fetch(request);
    }});
    for(const server of [tls,daemon])closers.push(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
    await Promise.all([tls,daemon].map(server=>server.listening?undefined:once(server,'listening',{signal:termination})));
    const port=(server:typeof tls|typeof daemon)=>{
      const address=server.address();
      assert.ok(address&&typeof address!=='string');
      return address.port;
    };
    const origin='https://127.0.0.1:'+port(tls);
    const endpoint='/v1/runtime/devices/leases';
    const ownerRequest=(app:typeof local.app,token:string,path:string,body?:object)=>app.request(path,{
      method:body?'POST':'GET',
      headers:{authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'},
      body:body?JSON.stringify(body):undefined,
    });
    const newTask=async(app:typeof local.app,token:string)=>{
      const response=await ownerRequest(app,token,'/v1/runtime/tasks',{messageId:randomUUID(),text:'synthetic device proof'});
      assert.equal(response.status,201);
      return (await response.json() as {task:{id:string}}).task.id;
    };
    const localTask=await newTask(local.app,localOwnerToken),remoteTask=await newTask(relay.app,relayOwnerToken);
    const localLaunch=await newTask(local.app,localOwnerToken),remoteLaunch=await newTask(relay.app,relayOwnerToken);
    const {task:{approval:launchGate}}=await (await ownerRequest(local.app,localOwnerToken,'/v1/runtime/tasks/'+localLaunch)).json() as
      {task:{approval:{id:string;actionDigest:string}}};
    const lease=await ownerRequest(relay.app,relayOwnerToken,endpoint,{nodeId:'tls-fixture'});
    assert.equal(lease.status,201);
    const {nodeId,leaseId,token}=await lease.json() as {nodeId:string;leaseId:string;token:string};
    const config=join(base,'relay.json');
    await writeFile(config,JSON.stringify({origin,nodeId,leaseId,token,port:port(daemon),lastCommand:0,lastEvent:0,
      bindings:[{remoteTaskId:remoteTask,localTaskId:localTask,allowCancel:true},
        {remoteTaskId:remoteLaunch,localTaskId:localLaunch,allowCancel:false,
          dispatch:{approvalId:launchGate.id,actionDigest:launchGate.actionDigest}}]}),{mode:0o600,flag:'wx'});
    const first=once(receipts,'dropped',{signal:termination});
    void first.catch(()=>{});
    const requestedAt=performance.now();
    const requested=await ownerRequest(relay.app,relayOwnerToken,endpoint+'/commands',
      {nodeId,leaseId,requestId:randomUUID(),taskId:remoteTask,kind:'TASK_CANCEL'});
    assert.deepEqual(await requested.json(),{seq:1});
    const address=fileURLToPath(import.meta.url);
    // Only this synthetic child trusts the ephemeral CA. Never disable certificate verification.
    function start(){
      const proc=spawn(process.execPath,[address,'--fixture-relay',config],{env:{PATH:process.env.PATH,HOME:localHome,
        NODE_EXTRA_CA_CERTS:cert,RUNDO_PROOF_LOCAL_OWNER:localOwnerToken},stdio:['ignore','pipe','pipe']});
      child=proc;
      let stdout='';
      proc.stdout?.on('data',chunk=>{stdout+=String(chunk);});
      proc.stderr?.resume();
      const closed=once(proc,'close');
      const premature=closed.then(()=>{throw Error('Synthetic device process exited before receipt');});
      void premature.catch(()=>{});
      return {proc,closed,premature,stdout:()=>stdout};
    }
    const original=start();
    const [firstSequence,firstAt]=await Promise.race([first,original.premature]);
    assert.equal(firstSequence,1);
    const received=relayDb.prepare('SELECT 1 FROM tunnel_events WHERE node=? AND lease=? AND seq=? AND kind=? AND task=?');
    assert.ok(received.get(nodeId,leaseId,1,'accepted',remoteTask));
    original.proc.kill('SIGKILL');
    assert.deepEqual(await original.closed,[null,'SIGKILL']);
    const replayed=once(receipts,'accepted',{signal:termination});
    void replayed.catch(()=>{});
    const restart=start();
    assert.equal((await Promise.race([replayed,restart.premature]))[0],1);
    assert.equal(posted[1],posted[0]);
    assert.equal(cancellations,1);
    // The second wave is not released until the first durable receipt is recovered.
    const second=once(receipts,'accepted',{signal:termination});
    void second.catch(()=>{});
    const secondRequestedAt=performance.now();
    assert.deepEqual(await (await ownerRequest(relay.app,relayOwnerToken,endpoint+'/commands',{
      nodeId,leaseId,requestId:randomUUID(),taskId:remoteLaunch,kind:'TASK_DISPATCH'})).json(),{seq:2});
    const [lastSequence,lastAt]=await Promise.race([second,restart.premature]);
    assert.equal(lastSequence,2);
    assert.ok(received.get(nodeId,leaseId,2,'accepted',remoteLaunch));
    assert.ok(requestedAt<=firstAt&&firstAt<=secondRequestedAt&&secondRequestedAt<=lastAt);
    assert.equal((await (await ownerRequest(local.app,localOwnerToken,'/v1/runtime/tasks/'+localTask)).json() as
      {task:{state:string}}).task.state,'cancelled');
    assert.equal((await (await ownerRequest(relay.app,relayOwnerToken,'/v1/runtime/tasks/'+remoteTask)).json() as
      {task:{state:string}}).task.state,'queued');
    const gateState=async(app:typeof local.app,ownerToken:string,id:string)=>(await (await ownerRequest(app,ownerToken,
      '/v1/runtime/tasks/'+id)).json() as {task:{approval:{state:string}}}).task.approval.state;
    assert.equal(await gateState(local.app,localOwnerToken,localLaunch),'approved');
    assert.equal(await gateState(relay.app,relayOwnerToken,remoteLaunch),'pending');
    restart.proc.kill('SIGTERM');
    assert.deepEqual(await restart.closed,[0,null]);
    assert.deepEqual(JSON.parse(restart.stdout()),{stopped:true,lastCommand:2});
    const revoked=await ownerRequest(relay.app,relayOwnerToken,endpoint+'/revoke',{nodeId,leaseId});
    assert.deepEqual(await revoked.json(),{revoked:true});
    console.log(JSON.stringify({loopbackReceiptMs:[Math.round(firstAt-requestedAt),Math.round(lastAt-secondRequestedAt)]}));
    console.log('生产设备 SSE/POST 已通过双进程 TLS 回环验收：独立凭证、绑定取消仅执行一次、进程重启原样重投回执、固定本机审批；未使用外部网络。');
  }finally{
    if(child&&child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
    await Promise.allSettled(closers.map(close=>close()));
    await Promise.all([relay.close(),local.close()]);
    relayDb.close();localDb.close();
    await rm(base,{recursive:true,force:true});
  }
}
