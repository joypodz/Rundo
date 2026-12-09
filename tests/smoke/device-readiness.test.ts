import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {listenRuntimeLoopback} from '../../apps/server/src/runtime/loopback.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';
import {SqliteTunnelStore} from '../../packages/db/src/tunnel/sqlite.ts';
import {daemonRuntimePreflight} from '../../apps/cli/src/daemon/runtime-bridge.ts';
import {parseRelayConfig,reportDeviceReadiness} from '../../apps/cli/src/daemon/device-relay-command.ts';
import {tunnelClient} from '../../apps/cli/src/daemon/sse-post-client.ts';

it('rechecks pinned local approvals and distinguishes a healthy connection from a fresh task binding',async()=>{
  const now=()=>clock,owner={tenant:'fixture',actor:'owner'},other={tenant:'fixture',actor:'other'};
  let clock=1000,available=true;
  const ownerToken='ab'.repeat(32),key='ac'.repeat(32),localToken='ad'.repeat(32);
  const db=new DatabaseSync(':memory:'),localDb=new DatabaseSync(':memory:');
  const tunnel=new SqliteTunnelStore(db,now),localLedger=new SqliteRuntimeLedger(localDb,now),cloudLedger=new SqliteRuntimeLedger(db,now);
  const scope={nodeId:'desk',leaseId:randomUUID()},bind=vi.fn(async()=>undefined),hooks={bind,onText(){}};
  tunnel.grant(scope,key,owner);
  const cloud=createRuntimeApp({db,tunnel,owner,ownerToken,driverId:'local-acp',clock:now,hooks});
  const local=createRuntimeApp({db:localDb,owner,ownerToken:localToken,driverId:'local-acp',clock:now,localExecutionAvailable:()=>available,hooks});
  const server=await listenRuntimeLoopback(local);
  try{
    const input=(text:string)=>({channel:'web',installation:'runtime',thread:'direct',messageId:randomUUID(),text} as const);
    const remote=cloudLedger.receive(owner,input('synthetic remote request'),'local-acp').task;
    const unrelated=cloudLedger.receive(owner,input('synthetic unbound request'),'local-acp').task;
    const foreign=cloudLedger.receive(other,input('synthetic different owner'),'local-acp').task;
    const localTask=localLedger.receive(owner,input('must not leave the local runtime'),'local-acp').task;
    const right={approvalId:localTask.approval!.id,actionDigest:localTask.approval!.actionDigest};
    const origin='https://remote.fixture',sent:object[]=[];
    const request:typeof fetch=async(url,init)=>{
      if(init?.body)sent.push(JSON.parse(String(init.body)));
      return cloud.app.request(new URL(String(url)).pathname,init);
    };
    const transport=tunnelClient(origin,scope,key,request),signal=new AbortController().signal;
    const config=parseRelayConfig({origin,...scope,token:key,port:Number(new URL(server.url).port),lastCommand:0,lastEvent:0,
      bindings:[{remoteTaskId:remote.id,localTaskId:localTask.id,allowCancel:false,dispatch:right}],reportReadiness:true});
    const probe=daemonRuntimePreflight(String(config.port),localToken);
    const resources='/v1/runtime/devices/leases';
    const auth={authorization:'Bearer rundo-owner-'+ownerToken};
    const get=async(id:string)=>(await cloud.app.request(resources+'/'+scope.nodeId+'/'+scope.leaseId+'/tasks/'+id+'/readiness',{headers:auth}));
    expect(await (await get(remote.id)).json()).toEqual({readiness:'unknown'});
    expect((await get(foreign.id)).status).toBe(404);
    const older=await transport.readinessChallenge(signal);
    const newer=await transport.readinessChallenge(signal);
    await expect(transport.reportReadiness(older,[remote.id],signal)).rejects.toThrow();
    await transport.reportReadiness(newer,[],signal);
    await expect(transport.reportReadiness(newer,[remote.id],signal)).rejects.toThrow();
    expect(await (await get(remote.id)).json()).toEqual({readiness:'not_ready'});
    await expect(probe([{taskId:localTask.id,approvalId:right.approvalId,actionDigest:'fe'.repeat(32)}])).resolves.toEqual([]);

    await reportDeviceReadiness(config,probe,transport,signal);
    expect(await (await get(remote.id)).json()).toEqual({readiness:'ready'});
    expect(await (await get(unrelated.id)).json()).toEqual({readiness:'not_ready'});
    expect(await (await cloud.app.request(resources,{headers:auth})).json()).toMatchObject({devices:[{
      ...scope,lastSeen:1000,readiness:{state:'ready',count:1},
    }]});
    expect(JSON.stringify(sent)).not.toContain(right.approvalId);
    expect(JSON.stringify(sent)).not.toContain(right.actionDigest);
    expect(JSON.stringify(sent)).not.toContain(localTask.id);
    expect(JSON.stringify(sent)).not.toContain('must not leave');
    expect(bind).not.toHaveBeenCalled();
    expect(localLedger.get(owner,localTask.id)?.approval?.state).toBe('pending');
    expect(cloudLedger.get(owner,remote.id)?.approval?.state).toBe('pending');

    available=false;clock+=1000;
    await reportDeviceReadiness(config,probe,transport,signal);
    expect(await (await get(remote.id)).json()).toEqual({readiness:'not_ready'});
    expect(await (await cloud.app.request(resources,{headers:auth})).json()).toMatchObject({devices:[{
      lastSeen:2000,readiness:{state:'not_ready',count:0},
    }]});
    clock+=15_000;
    expect(await (await get(remote.id)).json()).toEqual({readiness:'unknown'});
    expect(await (await cloud.app.request(resources,{headers:auth})).json()).toMatchObject({devices:[{
      readiness:{state:'stale',count:0},
    }]});
    const stale=await transport.readinessChallenge(signal);
    expect(tunnel.revoke(scope,owner)).toBe(true);
    await expect(transport.reportReadiness(stale,[remote.id],signal)).rejects.toThrow();
    expect((await get(remote.id)).status).toBe(404);
  }finally{await server.close();await cloud.close();db.close();localDb.close();}
},15_000);
