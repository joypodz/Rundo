import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {tunnelClient} from '../../apps/cli/src/daemon/sse-post-client.ts';
import {tunnelRelay} from '../../apps/cli/src/daemon/tunnel-relay.ts';
import {parseRelayConfig,scopedDeviceAction,scopedDeviceObservation} from '../../apps/cli/src/daemon/device-relay-command.ts';
import {deviceOwnerRoutes} from '../../apps/server/src/gateway/device-owner.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';
import {SqliteTunnelStore} from '../../packages/db/src/tunnel/sqlite.ts';

const owner={tenant:'fixture',actor:'owner'},other={...owner,actor:'other'};
const endpoint='/v1/runtime/devices/leases';

it('issues and revokes an owner-bound lease, keeping command retries scoped and idempotent',async()=>{
  const db=new DatabaseSync(':memory:');
  let now=1000;
  const store=new SqliteTunnelStore(db,()=>now);
  const ledger=new SqliteRuntimeLedger(db,()=>1000);
  const app=deviceOwnerRoutes(store,ledger,async request=>{
    const value=request.headers.get('authorization');
    if(value==='fixture owner')return owner;
    if(value==='fixture other')return other;
  });
  const post=(path:string,body:unknown,authorization='fixture owner')=>app.request(path,{
    method:'POST',headers:{authorization,'content-type':'application/json'},body:JSON.stringify(body),
  });
  const status=(authorization='fixture owner')=>app.request(endpoint,{headers:{authorization}});
  try{
    expect((await post(endpoint,{nodeId:'fixture-node'},'invalid')).status).toBe(401);
    const issued=await post(endpoint,{nodeId:'fixture-node'});
    expect(issued.status).toBe(201);
    expect(issued.headers.get('cache-control')).toBe('no-store');
    const {nodeId,leaseId,token,expiresAt}=await issued.json() as {nodeId:string;leaseId:string;token:string;expiresAt:number};
    const scope={nodeId,leaseId};
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(expiresAt).toBe(181_000);
    expect((await post(endpoint,{nodeId:'fixture-node'},'fixture other')).status).toBe(409);
    expect((await post(endpoint+'/revoke',scope,'fixture other')).status).toBe(404);
    expect((await post(endpoint,{nodeId:'other'},'Bearer '+token)).status).toBe(401);
    const event={channel:'web' as const,installation:'runtime',thread:'direct',messageId:randomUUID(),text:'synthetic'};
    const {task}=ledger.receive(owner,event,'local-acp');
    const foreign=ledger.receive(other,{...event,messageId:randomUUID()},'local-acp').task;
    const command={...scope,requestId:randomUUID(),taskId:task.id,kind:'TASK_DISPATCH'};
    expect((await post(endpoint+'/commands',{...command,taskId:foreign.id},'fixture other')).status).toBe(409);
    expect(await (await post(endpoint+'/commands',command)).json()).toEqual({seq:1});
    expect(await (await post(endpoint+'/commands',command)).json()).toEqual({seq:1});
    expect((await post(endpoint+'/commands',{...command,kind:'TASK_CANCEL'})).status).toBe(409);
    expect(store.after(scope,0)).toEqual([{seq:1,kind:'TASK_DISPATCH',taskId:task.id}]);
    expect(await (await status()).json()).toEqual({devices:[{...scope,expiresAt,lastSeen:null,observedAgeMs:null}]});
    expect(await (await status('fixture other')).json()).toEqual({devices:[]});
    expect(store.authenticate('Bearer '+token)?.valid()).toBe(true);
    now=2500;
    expect(await (await status()).json()).toEqual({devices:[{...scope,expiresAt,lastSeen:1000,observedAgeMs:1500}]});
    expect((await post(endpoint+'/revoke',scope)).status).toBe(200);
    expect(store.authenticate('Bearer '+token)).toBeUndefined();
  }finally{db.close();}
});

it('carries a bound device command through production SSE and POST, reconciling a lost receipt without reapplying',async()=>{
  const db=new DatabaseSync(':memory:'),store=new SqliteTunnelStore(db),ledger=new SqliteRuntimeLedger(db);
  const ownerToken='da'.repeat(32);
  const runtime=createRuntimeApp({db,owner,ownerToken,driverId:'local-acp',tunnel:store,hooks:{async bind(){return undefined;},onText(){}}});
  const {app}=runtime;
  const origin='https://fixture.invalid',stop=new AbortController();
  const ownerPost=(suffix:string,body:object)=>app.request(endpoint+suffix,{method:'POST',
    headers:{authorization:'Bearer rundo-owner-'+ownerToken,'content-type':'application/json'},body:JSON.stringify(body)});
  const batches:string[]=[];
  // The server really consumes the first batch; only its response is lost at the transport seam.
  const request:typeof fetch=async(input,options)=>{
    const req=new Request(input,options);
    expect(new URL(req.url).origin).toBe(origin);
    if(req.method!=='POST')return app.fetch(req);
    batches.push(await req.clone().text());
    const response=await app.fetch(req);
    if(batches.length===1){
      expect(response.status).toBe(200);
      await response.body?.cancel();
      throw Error('fixture lost response');
    }
    return response;
  };
  try{
    const created=await ownerPost('',{nodeId:'relay-fixture'});
    expect(created.status).toBe(201);
    const {nodeId,leaseId,token}=await created.json() as {nodeId:string;leaseId:string;token:string};
    const scope={nodeId,leaseId};
    const {task}=ledger.receive(owner,{channel:'web',installation:'runtime',thread:'direct',
      messageId:randomUUID(),text:'remote fixture must not be sent to device'},'local-acp');
    const localTaskId=randomUUID();
    const command={...scope,requestId:randomUUID(),taskId:task.id,kind:'TASK_CANCEL'};
    expect(await (await ownerPost('/commands',command)).json()).toEqual({seq:1});
    expect(await (await ownerPost('/commands',command)).json()).toEqual({seq:1});
    const local=vi.fn(async(id:string)=>({id,state:'cancel_requested' as const,cancellationRequested:true}));
    const config=parseRelayConfig({origin,...scope,token,port:8765,lastCommand:0,lastEvent:0,
      bindings:[{remoteTaskId:task.id,localTaskId,allowCancel:true}]});
    const client=tunnelClient(origin,scope,token,request);
    const relay=tunnelRelay({...client,async post(events,signal){
      const ack=await client.post(events,signal);
      stop.abort();
      return ack;
    }},{lastCommand:0,lastEvent:0,apply:scopedDeviceAction(config,local)});
    const timeout=setTimeout(()=>stop.abort(),2500);
    try{await relay.run(stop.signal);}finally{clearTimeout(timeout);}
    expect(relay.lastCommand).toBe(1);
    expect(local).toHaveBeenCalledExactlyOnceWith(localTaskId,'cancel');
    expect(batches).toHaveLength(2);
    expect(batches[0]).toBe(batches[1]);
    expect(JSON.parse(batches[0])).toEqual({v:1,...scope,events:[{kind:'accepted',taskId:task.id,seq:1}]});
    expect((await ownerPost('/revoke',scope)).status).toBe(200);
    expect((await app.request('/api/tunnel/stream',{headers:{authorization:'Bearer '+token}})).status).toBe(401);
  }finally{stop.abort();await runtime.close();db.close();}
},8000);

it.each(['within lease','after lease expiry'])('runs only the pinned local approval through ACP (%s)',async scenario=>{
  const {daemonRuntimeLaunch,daemonRuntimeStatus}=await import('../../apps/cli/src/daemon/runtime-bridge.ts');
  const {listenRuntimeLoopback}=await import('../../apps/server/src/runtime/loopback.ts');
  const {mkdtemp,realpath,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {fileURLToPath}=await import('node:url');
  const db=new DatabaseSync(':memory:'),clock=Date.now,ownerToken='ef'.repeat(32);
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-device-approved-acp-')));
  const peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
  const executable=await realpath(process.execPath);
  const bind=vi.fn(async(_who:{tenant:string;actor:string},task:{id:string})=>({agent:{executable,cwd:root,args:[peer,'ready',task.id+':start']},
    grant:{owner:owner.actor,workspace:'fixture',root},current:()=>true}));
  const terminal=Promise.withResolvers<void>(),stop=new AbortController();
  let runner:Promise<void>|undefined;
  const runtime=createRuntimeApp({db,owner,ownerToken,driverId:'local-acp',hooks:{bind,onText(){},
    async reconcileResult(_task,evidence){
      if(evidence.stopReason==='end_turn'){await terminal.promise;return {state:'succeeded',summary:'fixture verified'};}
    }}});
  const server=await listenRuntimeLoopback(runtime);
  const remoteDb=new DatabaseSync(':memory:');
  let cloudNow=1000;
  const tunnel=new SqliteTunnelStore(remoteDb,()=>cloudNow);
  const cloud=createRuntimeApp({db:remoteDb,owner,ownerToken,driverId:'local-acp',tunnel,
    hooks:{async bind(){return undefined;},onText(){}}});
  try{
    const ledger=new SqliteRuntimeLedger(db,clock);
    const {task}=ledger.receive(owner,{channel:'web',installation:'runtime',thread:'direct',messageId:randomUUID(),
      text:'synthetic approved text'},'local-acp');
    const {id,approval}=task;
    const remoteLedger=new SqliteRuntimeLedger(remoteDb,clock);
    const remoteId=remoteLedger.receive(owner,{channel:'web',installation:'runtime',thread:'direct',messageId:randomUUID(),
      text:'synthetic cloud task'},'local-acp').task.id;
    const admin='Bearer rundo-owner-'+ownerToken;
    const post=(suffix:string,body:object)=>cloud.app.request(endpoint+suffix,{method:'POST',
      headers:{authorization:admin,'content-type':'application/json'},body:JSON.stringify(body)});
    const grant=await post('',{nodeId:'device'});
    expect(grant.status).toBe(201);
    const {nodeId,leaseId,token,expiresAt}=await grant.json() as {nodeId:string;leaseId:string;token:string;expiresAt:number};
    if(scenario==='after lease expiry')cloudNow=expiresAt-1;
    const path=endpoint+'/'+nodeId+'/'+leaseId+'/tasks/'+remoteId;
    const view=async()=>(await cloud.app.request(path,{headers:{authorization:admin}})).json();
    expect((await cloud.app.request(path,{headers:{authorization:'Bearer '+token}})).status).toBe(401);
    if(!approval)throw Error("fixture missing local approval");
    await runtime.pump();
    expect(bind).not.toHaveBeenCalled();
    const port=new URL(server.url).port;
    const local=daemonRuntimeStatus(port,ownerToken)!,launch=daemonRuntimeLaunch(port,ownerToken);
    const binding={origin:'https://fixture.invalid',nodeId,leaseId,token,port:Number(port),
      lastCommand:0,lastEvent:0,bindings:[{remoteTaskId:remoteId,localTaskId:id,allowCancel:false,observe:true,
        dispatch:{approvalId:approval.id,actionDigest:approval.actionDigest}}]};
    const command={v:1 as const,nodeId:binding.nodeId,leaseId:binding.leaseId,seq:1,kind:'TASK_DISPATCH' as const,taskId:remoteId};
    const bad=parseRelayConfig({...binding,bindings:[{...binding.bindings[0],
      dispatch:{approvalId:approval.id,actionDigest:'00'.repeat(32)}}]});
    expect(await scopedDeviceAction(bad,local,launch)(command,new AbortController().signal)).toBe('refused');
    expect(ledger.get(owner,id)?.approval?.state).toBe('pending');
    const act=scopedDeviceAction(parseRelayConfig(binding),local,launch),signal=new AbortController().signal;
    expect(await act(command,signal)).toBe('accepted');
    expect(await act(command,signal)).toBe('accepted'); // Same exact local decision is durable and idempotent.
    expect(ledger.get(owner,id)?.approval?.state).toBe('approved');
    await post('/commands',{nodeId,leaseId,requestId:randomUUID(),taskId:remoteId,kind:'TASK_DISPATCH'});
    expect(await view()).toMatchObject({lastReceipt:null,lastReportedState:null});
    const config=parseRelayConfig(binding);
    const transport=tunnelClient(config.origin,{nodeId,leaseId},token,async(input,options)=>cloud.app.fetch(new Request(input,options)));
    const relay=tunnelRelay(transport,{lastCommand:0,lastEvent:0,apply:act,observe:scopedDeviceObservation(config,local)});
    runner=relay.run(stop.signal);
    void runner.catch(()=>{});
    await vi.waitFor(async()=>{void runtime.pump();expect(await view()).toMatchObject({lastReceipt:'accepted',lastReportedState:'running'});},
      {timeout:3500,interval:40});
    if(scenario==='after lease expiry'){
      cloudNow=expiresAt;
      expect((await cloud.app.request(path,{headers:{authorization:admin}})).status).toBe(404);
      await expect(runner).rejects.toThrow('设备租约不再授权');
      terminal.resolve();
      await vi.waitFor(async()=>{void runtime.pump();expect(ledger.get(owner,id)?.state).toBe('succeeded');},
        {timeout:3500,interval:40});
      await expect(transport.post([{seq:3,kind:'succeeded',taskId:remoteId}])).rejects.toThrow('设备租约不再授权');
      const lease=await post('',{nodeId});
      expect(lease.status).toBe(201);
      const replaced=await lease.json() as {nodeId:string;leaseId:string;token:string};
      expect(replaced.leaseId).not.toBe(leaseId);
      const headers={authorization:'Bearer '+replaced.token,'content-type':'application/json'};
      expect((await cloud.app.request('/api/tunnel/events',{method:'POST',headers,
        body:JSON.stringify({v:1,nodeId,leaseId,events:[{seq:3,kind:'succeeded',taskId:remoteId}]})})).status).toBe(403);
      expect(await tunnel.after(replaced,0)).toEqual([]);
      expect((await cloud.app.request(endpoint+'/'+nodeId+'/'+replaced.leaseId+'/tasks/'+remoteId,
        {headers:{authorization:admin}})).status).toBe(404);
      expect((await cloud.app.request(path,{headers:{authorization:admin}})).status).toBe(404);
      const {nodeId:freshNode,leaseId:freshLease,token:freshToken}=replaced;
      const freshScope={nodeId:freshNode,leaseId:freshLease};
      const freshView=()=>cloud.app.request(endpoint+'/'+freshNode+'/'+freshLease+'/tasks/'+remoteId,
        {headers:{authorization:admin}});
      const query={...freshScope,taskId:remoteId,kind:'TASK_OBSERVE',requestId:randomUUID()};
      const freshTransport=tunnelClient(config.origin,freshScope,freshToken,async(input,options)=>cloud.app.fetch(new Request(input,options)));
      await expect(freshTransport.post([{seq:1,kind:'succeeded',taskId:remoteId}])).rejects.toThrow();
      expect(await (await post('/commands',query)).json()).toEqual({seq:1});
      expect(await (await post('/commands',query)).json()).toEqual({seq:1});
      expect(await (await freshView()).json()).toMatchObject({lastReceipt:null,lastReportedState:null});
      const readOnly=parseRelayConfig({...binding,...freshScope,token:freshToken,bindings:[
        {remoteTaskId:remoteId,localTaskId:id,allowCancel:false,readOnlyStatus:true},
      ]});
      const localRead=vi.fn(local),neverApply=vi.fn(async()=>{throw Error('observation must not invoke the action handler');});
      const freshStop=new AbortController();
      const run=tunnelRelay(freshTransport,{lastCommand:0,lastEvent:0,apply:neverApply,
        observe:scopedDeviceObservation(readOnly,localRead)}).run(freshStop.signal);
      void run.catch(()=>{});
      try{
        await vi.waitFor(async()=>expect(await (await freshView()).json()).toMatchObject({
          lastReceipt:'accepted',lastReportedState:'succeeded',
        }),{timeout:3500,interval:40});
        expect(localRead).toHaveBeenCalledExactlyOnceWith(id);
        expect(neverApply).not.toHaveBeenCalled();
      }finally{freshStop.abort();await run;}
      expect((await cloud.app.request(path,{headers:{authorization:admin}})).status).toBe(404);
      expect(bind).toHaveBeenCalledTimes(1);
      expect(remoteLedger.get(owner,remoteId)?.state).toBe('queued');
      return;
    }
    terminal.resolve();
    await vi.waitFor(async()=>{void runtime.pump();expect(await view()).toMatchObject({lastReceipt:'accepted',lastReportedState:'succeeded'});},
      {timeout:3500,interval:40});
    expect(bind).toHaveBeenCalledTimes(1);
    expect(relay.lastCommand).toBe(1);
    expect(remoteLedger.get(owner,remoteId)?.state).toBe('queued');
    expect(ledger.get(owner,id)?.text).toBe('synthetic approved text');
    expect(JSON.stringify(await view())).not.toContain('synthetic');
    await post('/revoke',{nodeId,leaseId});
    expect((await cloud.app.request(path,{headers:{authorization:admin}})).status).toBe(404);
  }finally{
    terminal.resolve();stop.abort();
    try{await (scenario==='after lease expiry'?runner?.catch(()=>{}):runner);}finally{await cloud.close();await server.close();remoteDb.close();db.close();await rm(root,{recursive:true,force:true});}
  }
},12000);
