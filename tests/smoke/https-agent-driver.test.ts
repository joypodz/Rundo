import {http,HttpResponse} from 'msw';
import {setupServer} from 'msw/node';
import {mapFixtureOrigins} from '../helpers/msw-loopback.ts';
import {afterAll,afterEach,beforeAll,expect,it,vi} from 'vitest';
import {HttpsAgentDriver} from '../../packages/agent-drivers/src/index.ts';

const endpoint='https://agent.fixture.test/rundo/',server=setupServer();
const wireEndpoint='http://127.0.0.1:19104/rundo/',redirect='http://127.0.0.1:19105/path';
let restoreFetch:()=>void;
const owner={tenant:'fixture',actor:'owner'},credential='synthetic-credential-only';
const request={runId:'fixture-run',idempotencyKey:'fixture-run:start',prompt:'synthetic task'};
beforeAll(()=>{
  server.listen({onUnhandledFrame:'error'});
  restoreFetch=mapFixtureOrigins(new Map([[new URL(endpoint).origin,new URL(wireEndpoint).origin],
    [new URL(redirect).origin,new URL(redirect).origin]]));
});
afterEach(()=>server.resetHandlers());
afterAll(()=>{restoreFetch?.();server.close();});

it('sends only one approved HTTPS run and one cancellation and verifies their scoped receipts',async()=>{
  const calls:string[]=[],observed:unknown[]=[],approve=vi.fn(()=>true);
  server.use(
    http.post(wireEndpoint+'runs',async({request:wire})=>{
      calls.push('start');
      observed.push({authorization:wire.headers.get('authorization'),key:wire.headers.get('idempotency-key'),body:await wire.json()});return HttpResponse.json({runId:'fixture-run',externalId:'provider-job'});
    }),
    http.get(wireEndpoint+'runs/provider-job',({request:wire})=>{
      observed.push({key:wire.headers.get('idempotency-key')});
      calls.push('status');return HttpResponse.json({runId:'fixture-run',externalId:'provider-job',status:{state:'running'}});
    }),
    http.post(wireEndpoint+'runs/provider-job/cancel',async({request:wire})=>{
      calls.push('cancel');
      observed.push({key:wire.headers.get('idempotency-key'),body:await wire.json()});return HttpResponse.json({ack:true,runId:'fixture-run',externalId:'provider-job'});
    }),
  );
  const driver=new HttpsAgentDriver({endpoint,owner,credential:()=>credential,approve});
  await expect(driver.start(request,{...owner,actor:'another'})).rejects.toThrow();
  await expect(driver.getStatus('provider-job')).rejects.toThrow();
  await expect(Promise.all([driver.start(request,owner),driver.start(request,owner)]))
    .resolves.toEqual([{externalId:'provider-job'},{externalId:'provider-job'}]);
  expect(approve).toHaveBeenCalledExactlyOnceWith(owner,request);
  await expect(driver.start({...request,prompt:'changed'},owner)).rejects.toThrow();
  await expect(driver.getStatus('provider-job')).resolves.toEqual({state:'running'});
  await expect(driver.requestCancel('provider-job','incorrect')).rejects.toThrow();
  await Promise.all([driver.requestCancel('provider-job','fixture-run:cancel'),driver.requestCancel('provider-job','fixture-run:cancel')]);
  expect(calls).toEqual(['start','status','cancel']);
  expect(observed).toEqual([
    {authorization:'Bearer '+credential,key:'fixture-run:start',body:{runId:'fixture-run',prompt:'synthetic task'}},
    {key:null},{key:'fixture-run:cancel',body:{runId:'fixture-run'}},
  ]);
},20_000);

it.each(['redirect','wrong-identity','oversized','unauthorized'])('fails closed on %s without another dispatch or credential forwarding',async mode=>{
  const provided=vi.fn(),posted=vi.fn();
  server.use(http.post(wireEndpoint+'runs',()=>{
    posted();
    if(mode==='redirect')return HttpResponse.redirect(redirect);
    if(mode==='wrong-identity')return HttpResponse.json({runId:'different',externalId:'id'});
    return HttpResponse.json({runId:'fixture-run',externalId:'x'.repeat(17_000)});
  }),http.all(redirect,()=>{provided();return HttpResponse.json({});}));
  const driver=new HttpsAgentDriver({endpoint,owner,credential:()=>credential,approve:()=>mode!=='unauthorized'});
  await expect(driver.start(request,owner)).rejects.toThrow('不会自动重试');
  await expect(driver.start(request,owner)).rejects.toThrow('不会自动重试');
  expect(posted).toHaveBeenCalledTimes(mode==='unauthorized'?0:1);
  expect(provided).not.toHaveBeenCalled();
},12_000);

it.each([401,402,429] as const)('blocks new runs after HTTP %s without blocking checks of an existing receipt',async(status)=>{
  const posted=vi.fn(),approve=vi.fn(()=>true);
  server.use(http.post(wireEndpoint+'runs',async({request:wire})=>{
    const {runId}=await wire.json() as {runId:string};
    posted(runId);
    if(runId==='fixture-run')return HttpResponse.json({runId,externalId:'existing-provider-job'});
    return HttpResponse.json({error:'provider private detail'},{status});
  }),http.get(wireEndpoint+'runs/existing-provider-job',()=>
    HttpResponse.json({runId:'fixture-run',externalId:'existing-provider-job',status:{state:'running'}})));
  const driver=new HttpsAgentDriver({endpoint,owner,credential:()=>credential,approve});
  await expect(driver.start(request,owner)).resolves.toEqual({externalId:'existing-provider-job'});
  const second={...request,runId:'second',idempotencyKey:'second:start'};
  await expect(driver.start(second,owner)).rejects.toThrow('不会自动重试');
  expect(driver.providerAvailability).toMatchObject(status===429?{state:'cooldown'}:{state:'offline',reason:status});
  await expect(driver.start(second,owner)).rejects.toThrow('不会自动重试');
  await expect(driver.start({...request,runId:'third',idempotencyKey:'third:start'},owner)).rejects.toThrow('不会自动重试');
  await expect(driver.getStatus('existing-provider-job')).resolves.toEqual({state:'running'});
  expect(posted.mock.calls).toEqual([['fixture-run'],['second']]);
  expect(approve).toHaveBeenCalledTimes(2);
});
