import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {expect,it} from 'vitest';
import {deviceOwnerRoutes} from '../../apps/server/src/runtime-device-owner.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime-ledger.ts';
import {SqliteTunnelStore} from '../../packages/db/src/tunnel-store.ts';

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
