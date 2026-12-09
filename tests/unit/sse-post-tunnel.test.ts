import {expect,it,vi} from 'vitest';
import {tunnelClient} from '../../apps/cli/src/daemon/sse-post-client.ts';

const origin='https://fixture.invalid',scope={nodeId:'node-one',leaseId:'lease-one'},token='a'.repeat(64);
const frame=(event:object)=>new Response('id: 4\r\nevent: command\r\ndata: '+JSON.stringify(event)+'\r\n\r\n',{
  headers:{'content-type':'text/event-stream; charset=utf-8'},
});
it('reconnects after a cursor and returns only scoped contiguous commands',async()=>{
  const event={v:1,...scope,seq:4,taskId:'task-one',kind:'TASK_DISPATCH'};
  const request=vi.fn(async(_url:string|URL|Request,_options?:RequestInit)=>frame(event));
  const client=tunnelClient(origin,scope,token,request);
  const seen=[];
  for await(const item of client.stream(3))seen.push(item);
  expect(seen).toEqual([event]);
  expect(request).toHaveBeenCalledExactlyOnceWith(origin+'/api/tunnel/stream',
    expect.objectContaining({redirect:'error',headers:{authorization:'Bearer '+token,accept:'text/event-stream','last-event-id':'3'}}));
});

it('rejects a foreign stream and never retries a bad POST acknowledgement',async()=>{
  const request=vi.fn(async(_url:string|URL|Request,options?:RequestInit)=>options?.method==='POST'
    ?Response.json({v:1,...scope,acceptedThrough:99})
    :frame({v:1,...scope,leaseId:'foreign',seq:4,taskId:'task-one',kind:'TASK_STEER'}));
  const client=tunnelClient(origin,scope,token,request);
  await expect(client.stream(3).next()).rejects.toThrow(/设备隧道未得到可归属的确认/);
  const events=[{seq:4,kind:'accepted' as const,taskId:'task-one'}];
  await expect(client.post(events)).rejects.toThrow(/设备隧道未得到可归属的确认/);
  const posts=request.mock.calls.filter(([, options])=>options?.method==='POST');
  expect(posts).toHaveLength(1);
  expect(posts[0][0]).toBe(origin+'/api/tunnel/events');
  expect(JSON.parse(String(posts[0][1]?.body))).toEqual({v:1,...scope,events});
  expect(()=>tunnelClient('http://fixture.invalid',scope,token)).toThrow();
  expect(()=>tunnelClient(origin+'/other',scope,token)).toThrow();
});

it('authenticates the server and client wire, validates scope, and refuses revoked leases',async()=>{
  const {makeTunnelRoutes}=await import('../../apps/server/src/gateway/tunnel-routes.ts');
  let valid=true;
  const lease={...scope,valid:()=>valid};
  const post=vi.fn(async(_lease,events)=>events.at(-1)?.seq);
  const subscribe=vi.fn(async function*(_lease,after:number){
    if(after!==3)throw Error('invalid fixture cursor');
    yield {seq:4,kind:'TASK_DISPATCH' as const,taskId:'task-one'};
  });
  const app=makeTunnelRoutes({
    async authenticate(header){return header==='Bearer '+token?lease:undefined;},
    async subscribe(lease,after){return subscribe(lease,after);},post,
  });
  const fn=(input:string|URL|Request,init?:RequestInit)=>Promise.resolve(app.fetch(new Request(input,init)));
  const client=tunnelClient(origin,scope,token,fn);
  const seen=[];
  for await(const command of client.stream(3))seen.push(command);
  expect(seen).toEqual([{v:1,...scope,seq:4,kind:'TASK_DISPATCH',taskId:'task-one'}]);
  const events=[{seq:4,kind:'accepted' as const,taskId:'task-one'}];
  expect(await client.post(events)).toEqual({acceptedThrough:4});
  const wrong=tunnelClient(origin,{...scope,leaseId:'other'},token,fn);
  await expect(wrong.post(events)).rejects.toThrow();
  expect(post).toHaveBeenCalledTimes(1);
  valid=false;
  await expect(client.stream(4).next()).rejects.toThrow();
  expect(subscribe).toHaveBeenCalledTimes(1);
});

it('stops a held server stream when its consumer aborts',async()=>{
  const {makeTunnelRoutes}=await import('../../apps/server/src/gateway/tunnel-routes.ts');
  const controller=new AbortController();
  const next=vi.fn(()=>new Promise<IteratorResult<never>>(()=>{}));
  const stop=vi.fn(async()=>({done:true as const,value:undefined}));
  const app=makeTunnelRoutes({
    async authenticate(){return {...scope,valid:()=>true};},
    async subscribe(){return {[Symbol.asyncIterator]:()=>({next,return:stop})};},
    async post(){return undefined;},
  });
  const response=await app.request(origin+'/api/tunnel/stream',{
    headers:{Authorization:'Bearer '+token},signal:controller.signal,
  });
  const reader=response.body!.getReader();
  const item=reader.read();
  const closed=expect(item).rejects.toThrow(/设备流中断/);
  await vi.waitFor(()=>expect(next).toHaveBeenCalledTimes(1));
  controller.abort();
  await closed;
  await vi.waitFor(()=>expect(stop).toHaveBeenCalledTimes(1));
});

it('rechecks an async lease while streaming and closes when it is revoked',async()=>{
  const {makeTunnelRoutes}=await import('../../apps/server/src/gateway/tunnel-routes.ts');
  let granted=true;
  const revoke=vi.fn(async()=>{granted=false;return {done:false as const,value:{seq:1,kind:'TASK_CANCEL' as const,taskId:'task-1'}};});
  const stop=vi.fn(async()=>({done:true as const,value:undefined}));
  const app=makeTunnelRoutes({
    async authenticate(){return {...scope,valid:async()=>granted};},
    async subscribe(){return {[Symbol.asyncIterator]:()=>({next:revoke,return:stop})};},
    async post(){return undefined;},
  });
  const response=await app.request(origin+'/api/tunnel/stream',{headers:{Authorization:'Bearer '+token}});
  expect(response.status).toBe(200);
  expect(await response.body?.getReader().read()).toEqual({done:true,value:undefined});
  await vi.waitFor(()=>expect(stop).toHaveBeenCalledOnce());
  expect(revoke).toHaveBeenCalledOnce();
});
