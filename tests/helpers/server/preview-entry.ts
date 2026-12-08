import { serveHttp } from '../../../apps/server/src/listen-http.ts';
import { createHmac,timingSafeEqual } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {ExternalScope,Inbound,Principal} from '../../../packages/protocol/src/index.ts';
import {listLocalWorkspaceAliases} from '../../../packages/protocol/src/local-workspaces.ts';
import { listRegisteredAgents,previewDataDir, previewToken } from '../../../packages/protocol/src/local-preview.ts';
import { Ledger, MockDevices, MockPairing } from '../../../packages/db/src/index.ts';
import { DurableMockDriver } from '../../../packages/agent-drivers/src/durable-mock.ts';
import { ControlPlane } from '../../../apps/server/src/control-plane.ts';
import { makeApp } from '../../../apps/server/src/app.ts';
import {makeProtocolFixture} from '../../../apps/server/src/protocol-fixture.ts';
import { makeMockIngress } from '../../../apps/server/src/mock-channel.ts';
import { readStorageConfig,readPostgresSteeringFlag,readPostgresScheduleSnapshotFlag } from '../../../apps/server/src/storage.ts';
import { isLocalPreviewRequest } from '../../../apps/server/src/loopback.ts';
import {MockHostedLeases} from '../../../apps/server/src/cloud-runner/mock-leases.ts';
import {MockCredentialRehearsal} from '../../../apps/server/src/cloud-runner/mock-credential-rehearsal.ts';
import { attachMockDeviceSocket } from '../../../apps/server/src/mock-device-socket.ts';
import {listenMockDeviceTls,mockDeviceTlsServer} from '../../../apps/server/src/mock-device-tls.ts';
import {createRedisTaskWake} from '../../../apps/server/src/redis-task-wake.ts';
import {createRedisIngress} from '../../../apps/server/src/redis-ingress.ts';

const storage=readStorageConfig();
readPostgresSteeringFlag(storage.kind);
readPostgresScheduleSnapshotFlag(storage.kind);
const redisIngress=createRedisIngress(process.env);
const wake=createRedisTaskWake(process.env);
process.umask(0o077);
const port=Number(process.env.PORT||8787);
if(!Number.isInteger(port)||port<1||port>65535)throw new Error('无效端口');
const secureDevice=await mockDeviceTlsServer(process.env,port,storage.kind==='sqlite');
const grantOptIn=process.env.RUNDO_MOCK_DEVICE_REQUIRE_GRANT;
if(grantOptIn!==undefined&&grantOptIn!=='0'&&grantOptIn!=='1')throw Error('RUNDO_MOCK_DEVICE_REQUIRE_GRANT 必须为 0 或 1');
const deviceGrants=grantOptIn==='1';
if(deviceGrants&&(!secureDevice||process.env.RUNDO_MOCK_REQUIRE_PAIRING!=='1'))
  throw Error('模拟设备专用凭证要求本机 WSS 及强制配对；不会使用明文 WebSocket。');
const credentialOptIn=process.env.RUNDO_MOCK_HOSTED_CREDENTIALS;
if(credentialOptIn!==undefined&&credentialOptIn!=='0'&&credentialOptIn!=='1')
  throw Error('RUNDO_MOCK_HOSTED_CREDENTIALS 必须为 0 或 1');
if(credentialOptIn==='1'&&(storage.kind!=='sqlite'||process.env.RUNDO_MOCK_HOSTED!=='1'))
  throw Error('模拟凭据演练要求 SQLite 模拟托管模式。');
const workspaces=process.env.RUNDO_WEB_WORKSPACE_ALIASES;
if(workspaces!==undefined&&workspaces!=='0'&&workspaces!=='1')throw Error('RUNDO_WEB_WORKSPACE_ALIASES 必须为 0 或 1');
const readWorkspaceAliases=workspaces==='1'?()=>listLocalWorkspaceAliases(previewDataDir()):undefined;
const secret=await previewToken();
if(storage.kind==='postgres'){
  const {startPostgresPreview}=await import('../../../apps/server/src/postgres-preview.ts');
  await startPostgresPreview(storage,port,secret,redisIngress,wake,readWorkspaceAliases);
}else{
  const path=previewDataDir();
  await mkdir(path,{recursive:true,mode:0o700});
  const dbPath=join(path,'ledger.sqlite');
  const db=new Ledger(dbPath);
  const hostedDatabase=process.env.RUNDO_MOCK_HOSTED==='1'?new DatabaseSync(dbPath):undefined;
  hostedDatabase?.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL');
  const hosted=hostedDatabase?new MockHostedLeases(hostedDatabase,Date.now,true):undefined;
  const hostedProof=hostedDatabase&&credentialOptIn==='1'?(()=>{
    const key=createHmac('sha256',secret).update('rundo/mock-hosted-rehearsal-root/v1').digest();
    try{return new MockCredentialRehearsal(hostedDatabase,key,Date.now,true);}
    finally{key.fill(0);}
  })():undefined;
  const requirePairing=process.env.RUNDO_MOCK_REQUIRE_PAIRING;
  if(requirePairing!==undefined&&requirePairing!=='0'&&requirePairing!=='1')
    throw new Error('RUNDO_MOCK_REQUIRE_PAIRING 必须为 0 或 1');
  const pairing=new MockPairing(dbPath,secret);
  const devices=new MockDevices(dbPath,Date.now,requirePairing==='1');
  const mock=new DurableMockDriver(join(path,'mock-executor.sqlite'));
  const plane=new ControlPlane(db,mock,'preview-mock',process.env.RUNDO_PREVIEW_APPROVAL==='1'?()=>900_000:undefined,true);
  const expected=Buffer.from('Bearer '+secret);
  const mockChannelSecret=process.env.RUNDO_MOCK_CHANNEL_SECRET;
  const mockAgentSecret=process.env.RUNDO_MOCK_AGENT_SECRET;
  if(mockAgentSecret!==undefined&&(mockAgentSecret===secret||mockAgentSecret===mockChannelSecret))
    throw Error('模拟执行回调必须使用独立密钥');
  if(mockChannelSecret===secret)throw new Error('模拟渠道密钥不能与本地预览令牌相同');
  const mockIngress=mockChannelSecret===undefined?undefined:makeMockIngress(plane,mockChannelSecret);
  const coordinate=<T>(scope:ExternalScope,event:Inbound,work:()=>T)=>redisIngress?redisIngress.run(scope,event,work):work();
  const admit=(scope:ExternalScope,who:Principal,event:Inbound)=>
    coordinate(scope,event,()=>plane.receiveExternal(scope,who,event,()=>true));
  const stopThread=(who:Principal,event:Inbound,id:string)=>db.stopFromMockThread(who,event,id);
  const admitGitHub=(scope:ExternalScope,who:Principal,event:Inbound,delivery:string)=>
    coordinate(scope,event,()=>plane.receiveMockGitHub(who,event,delivery));
  const protocolFixture=mockChannelSecret===undefined?undefined:makeProtocolFixture(admit,mockChannelSecret,stopThread,admitGitHub,
    (_scope,who,event,delivery,id)=>plane.stopMockGitHub(who,event,delivery,id));
  const fragmentFixture=mockChannelSecret===undefined||process.env.RUNDO_MOCK_IM_FRAGMENTS!=='1'?undefined:
    makeProtocolFixture((scope,who,event)=>(event.channel==='telegram'||event.text.startsWith('/'))?
      admit(scope,who,event):coordinate(scope,event,()=>({fragment:db.bufferMockFragment(who,event)})),mockChannelSecret,stopThread);
  const authenticate=(authorization:string|undefined)=>{
    const got=Buffer.from(authorization||'');
    return got.length===expected.length && timingSafeEqual(got,expected)?{tenant:'preview',actor:'owner'}:undefined;
  };
  const webSocketEnabled=process.env.RUNDO_MOCK_DEVICE_WS==='1';
  const schedulesEnabled=process.env.RUNDO_MOCK_SCHEDULES==='1';
  const app=makeApp(plane,request=>authenticate(request.headers.get('authorization')??undefined),
    devices,mockIngress,pairing,process.env.RUNDO_MOCK_MCP_WRITE==='1',protocolFixture,webSocketEnabled,schedulesEnabled,fragmentFixture,hosted,mockAgentSecret,deviceGrants,hostedProof,()=>listRegisteredAgents(path),wake,readWorkspaceAliases);
  let stopDeviceSocket:(()=>void)|undefined;
  if(secureDevice){
    const authenticateDevice=deviceGrants?(header:string|undefined)=>header?.startsWith('Bearer ')?
      pairing.authorizeDeviceGrant(header.slice(7)):undefined:authenticate;
    stopDeviceSocket=attachMockDeviceSocket(secureDevice.server,devices,secureDevice.port,authenticateDevice);
    try{await listenMockDeviceTls(secureDevice);}
    catch(error){
      stopDeviceSocket();pairing.close();devices.close();mock.close();hostedProof?.close();hostedDatabase?.close();db.close();
      throw error;
    }
  }
  const server=serveHttp({fetch:(request,...rest)=>isLocalPreviewRequest(request,port)?
    app.fetch(request,...rest):new Response('This preview only accepts direct local requests.',{status:403}),
    hostname:'127.0.0.1',port},()=>console.log('Rundo local Mock API ready'));
  if(webSocketEnabled&&!secureDevice)stopDeviceSocket=attachMockDeviceSocket(server,devices,port,authenticate);
  let active:Promise<void>|undefined;
  let cursor='';
  let nextLeaseSweep=0,nextScheduleSweep=0;
  let closing=false;
  const timer=setInterval(()=>{
    if(active||closing)return;
    active=(async()=>{
      const now=Date.now();
      if(now>=nextLeaseSweep){db.expireChildLeases();hosted?.reap();hostedProof?.reap();nextLeaseSweep=now+1000;}
      if(schedulesEnabled&&now>=nextScheduleSweep){
        nextScheduleSweep=now+1000;
        db.tickMockSchedules(process.env.RUNDO_PREVIEW_APPROVAL==='1'?900_000:undefined);
      }
      if(fragmentFixture)db.flushMockFragments(process.env.RUNDO_PREVIEW_APPROVAL==='1'?900_000:undefined);
      const rows=db.runnable(cursor);
      cursor=rows.at(-1)?.id??'';
      for(const {id,...who} of rows){
        const before=wake?db.taskState(who,id):undefined;
        const after=await plane.tick(who,id);
        if(wake&&after?.state!==before)wake.notify();
      }
    })().catch(()=>{console.error('Rundo Mock tick failed');}).finally(()=>{active=undefined;});
  },200);
  const stop=()=>{
    if(closing)return;
    closing=true;clearInterval(timer);stopDeviceSocket?.();redisIngress?.close();wake?.close();
    secureDevice?.server.close();
    secureDevice?.server.closeAllConnections();
    server.close(async()=>{await active;pairing.close();devices.close();mock.close();hostedProof?.close();hostedDatabase?.close();db.close();});
  };
  process.once('SIGTERM',stop);
  process.once('SIGINT',stop);
}
