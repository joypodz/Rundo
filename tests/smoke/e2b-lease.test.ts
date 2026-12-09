import {mkdtempSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {sqliteSandboxCreateFence} from '../../packages/db/src/runtime/sandbox-create-fence.ts';
import {http,HttpResponse} from 'msw';
import {setupServer} from 'msw/node';
import {mapFixtureOrigins} from '../helpers/msw-loopback.ts';
import {afterAll,afterEach,beforeAll,expect,it,vi} from 'vitest';
import {makeE2bLeaseClient} from '../../packages/agent-drivers/src/sandbox/e2b-lease.ts';

const server=setupServer();
let restoreFetch:()=>void;
beforeAll(()=>{
  server.listen({onUnhandledFrame:'error'});
  restoreFetch=mapFixtureOrigins(new Map([['https://api.e2b.app',origin]]));
});
afterEach(()=>server.resetHandlers());
afterAll(()=>{restoreFetch?.();server.close();});
const scope={tenant:'tenant-fixture',actor:'owner-fixture',leaseId:'approved-run-fixture'};
let connection:DatabaseSync|undefined,directory:string|undefined;
afterEach(async()=>{
  connection?.close();connection=undefined;
  if(directory){await rm(directory,{recursive:true,force:true});directory=undefined;}
});
function createFence(){
  directory=mkdtempSync(join(tmpdir(),'rundo-e2b-test-'));
  return sqliteSandboxCreateFence(connection=new DatabaseSync(join(directory,'state.sqlite')));
}
const origin='http://127.0.0.1:19106',apiKey='synthetic_e2b_key_not_live';

it('allows only lease-scoped lifecycle, disables access and never returns vendor credentials',async()=>{
  const create=vi.fn(),pause=vi.fn(),resume=vi.fn(),destroy=vi.fn(),authorize=vi.fn(()=>true);
  let clock=Date.UTC(2026,0,2);
  server.use(http.post(origin+'/v2/sandboxes',async({request})=>{
    create(await request.json(),request.headers.get('x-api-key'),request.headers.get('idempotency-key'));
    return HttpResponse.json({sandboxID:'owned-fixture-sandbox',envdAccessToken:'never-expose',trafficAccessToken:'never-expose'},{status:201});
  }),http.post(origin+'/sandboxes/owned-fixture-sandbox/pause',()=>{pause();return new HttpResponse(null,{status:204});}),
  http.post(origin+'/v2/sandboxes/owned-fixture-sandbox/connect',async({request})=>{
    resume(await request.json());return HttpResponse.json({sandboxID:'owned-fixture-sandbox'},{status:201});
  }),http.delete(origin+'/sandboxes/owned-fixture-sandbox',()=>{destroy();return new HttpResponse(null,{status:204});}));
  const transient=new DatabaseSync(':memory:');
  try{expect(()=>sqliteSandboxCreateFence(transient)).toThrow('持久的 SQLite');}
  finally{transient.close();}
  const client=makeE2bLeaseClient({apiKey,template:'restricted-template',createFence:createFence(),authorize,clock:()=>clock});
  await expect(client.create(scope,181_000)).rejects.toThrow('未确认');
  const lease=await client.create(scope,30_000);
  expect(lease).toEqual({id:expect.stringMatching(/^[a-f0-9-]{36}$/),state:'active',expiresAt:clock+30_000});
  expect(create).toHaveBeenCalledExactlyOnceWith({
    templateID:'restricted-template',timeout:30,autoPause:false,autoResume:{enabled:false},pausedRetentionSeconds:3600,
    allow_internet_access:false,network:{allowPublicTraffic:false,exposeLocalhostPorts:false},
  },apiKey,lease.id);
  await expect(client.pause({...scope,actor:'unrelated-user'},lease.id)).rejects.toThrow('未确认');
  await expect(client.create(scope,30_000)).rejects.toThrow('未确认');
  expect(pause).not.toHaveBeenCalled();
  expect((await client.pause(scope,lease.id)).state).toBe('paused');
  clock+=10_750;
  expect((await client.resume(scope,lease.id)).state).toBe('active');
  expect(resume).toHaveBeenCalledExactlyOnceWith({timeout:19});
  expect(authorize.mock.calls).toEqual([[scope,'create'],[scope,'pause'],[scope,'resume']]);
  await client.destroy(scope,lease.id);
  await expect(client.resume(scope,lease.id)).rejects.toThrow('未确认');
  expect(destroy).toHaveBeenCalledTimes(1);
},15_000);

it('fences ambiguous creation and wrong-resource resume without repeating external requests',async()=>{
  const create=vi.fn(),resume=vi.fn(),foreign=vi.fn();
  server.use(http.post(origin+'/v2/sandboxes',()=>{
    create();
    return create.mock.calls.length===1?HttpResponse.error():HttpResponse.json({sandboxID:'fixture-own'},{status:201});
  }),http.post(origin+'/sandboxes/fixture-own/pause',()=>new HttpResponse(null,{status:204})),
  http.post(origin+'/v2/sandboxes/fixture-own/connect',()=>{
    resume();return HttpResponse.json({sandboxID:'fixture-foreign'},{status:201});
  }),http.delete(origin+'/sandboxes/fixture-own',()=>new HttpResponse(null,{status:204})),
  http.delete(origin+'/sandboxes/fixture-foreign',()=>{foreign();return new HttpResponse(null,{status:204});}));
  const client=makeE2bLeaseClient({apiKey,template:'restricted-template',createFence:createFence(),authorize:()=>true});
  await expect(client.create(scope,60_000)).rejects.toThrow('未确认');
  await expect(client.create(scope,60_000)).rejects.toThrow('未确认');
  expect(create).toHaveBeenCalledTimes(1);
  const other={...scope,leaseId:'next-lease-fixture'},lease=await client.create(other,60_000);
  await client.pause(other,lease.id);
  await expect(client.resume(other,lease.id)).rejects.toThrow('未确认');
  await expect(client.resume(other,lease.id)).rejects.toThrow('未确认');
  expect(resume).toHaveBeenCalledTimes(1);
  await client.destroy(other,lease.id);
  expect(foreign).not.toHaveBeenCalled();
},15_000);

it('commits the original intent before calling the provider and never reissues it after a lost reply and restart',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'rundo-e2b-fence-')),file=join(directory,'state.sqlite');
  const row=(db:DatabaseSync)=>db.prepare('SELECT * FROM sandbox_create_intents').get();
  let db=new DatabaseSync(file),clock=10_000;
  const outbound=vi.fn();
  try{
    const build=()=>makeE2bLeaseClient({apiKey,template:'restricted-template',createFence:sqliteSandboxCreateFence(db),
      authorize:()=>true,clock:()=>clock});
    const client=build();
    server.use(http.post(origin+'/v2/sandboxes',({request})=>{
      const other=new DatabaseSync(file);
      try{outbound(request.headers.get('idempotency-key'),row(other));}
      finally{other.close();}
      return HttpResponse.error();
    }));
    // An outer rollback must never erase an intent whose provider request already went out.
    db.exec('BEGIN');
    await expect(client.create(scope,30_000)).rejects.toThrow('未确认');
    expect(outbound).not.toHaveBeenCalled();
    db.exec('ROLLBACK');
    await expect(client.create(scope,30_000)).rejects.toThrow('未确认');
    const saved=row(db);
    expect(saved).toMatchObject({tenant:scope.tenant,actor:scope.actor,lease_id:scope.leaseId,created_at:10_000,expires_at:40_000});
    expect(outbound).toHaveBeenCalledExactlyOnceWith(saved?.idempotency_key,saved);
    db.close();
    db=new DatabaseSync(file);clock=75_000;
    await expect(build().create(scope,60_000)).rejects.toThrow('未确认');
    expect(row(db)).toEqual(saved);
    expect(outbound).toHaveBeenCalledTimes(1);
  }finally{db.close();await rm(directory,{recursive:true,force:true});}
},15_000);
