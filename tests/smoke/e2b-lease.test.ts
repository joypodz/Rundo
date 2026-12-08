import {http,HttpResponse} from 'msw';
import {setupServer} from 'msw/node';
import {afterAll,afterEach,beforeAll,expect,it,vi} from 'vitest';
import {makeE2bLeaseClient} from '../../packages/agent-drivers/src/e2b-lease.ts';

const server=setupServer();
beforeAll(()=>server.listen({onUnhandledFrame:'error'}));
afterEach(()=>server.resetHandlers());
afterAll(()=>server.close());
const scope={tenant:'tenant-fixture',actor:'owner-fixture',leaseId:'approved-run-fixture'};
const origin='https://api.e2b.app',apiKey='synthetic_e2b_key_not_live';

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
  const client=makeE2bLeaseClient({apiKey,template:'restricted-template',authorize,clock:()=>clock});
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
  const client=makeE2bLeaseClient({apiKey,template:'restricted-template',authorize:()=>true});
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
