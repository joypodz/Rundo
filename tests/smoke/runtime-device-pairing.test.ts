import {DatabaseSync} from 'node:sqlite';
import {expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {devicePairingRoutes} from '../../apps/server/src/gateway/device-pairing.ts';

const device='/api/device-pairing',browser='/v1/runtime/devices/pairing',leases='/v1/runtime/devices/leases';
const owner={tenant:'fixture',actor:'owner'},ownerToken='cc'.repeat(32),auth='Bearer rundo-owner-'+ownerToken;
const nodeId='test-desktop';
const json=(body:object,authorization?:string):RequestInit=>({method:'POST',headers:{
  'content-type':'application/json',...(authorization?{authorization}:{}),
},body:JSON.stringify(body)});
type Start={id:string;nodeId:string;code:string;fingerprint:string;secret:string;expiresAt:number};

it('pairs only after matching the device and confirmation; no code or device proof is a lease',async()=>{
  const db=new DatabaseSync(':memory:');
  const runtime=createRuntimeApp({db,owner,ownerToken,driverId:'local-acp',enableTunnel:true,
    hooks:{async bind(){return undefined;},onText(){}}});
  const {app}=runtime;
  const post=(route:string,payload:object,authorization?:string)=>app.request(route,json(payload,authorization));
  try{
    expect((await app.request(device+'/start',{method:'POST',body:JSON.stringify({nodeId})})).status).toBe(415);
    const response=await post(device+'/start',{nodeId});
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const started=await response.json() as Start;
    const {id,code,fingerprint,secret,expiresAt}=started;
    expect(code).toMatch(/^\d{6}$/);
    expect(secret).toMatch(/^[a-f0-9]{64}$/);
    expect((await post(browser+'/inspect',{code})).status).toBe(401);
    expect((await post(browser+'/inspect',{code},'Bearer '+secret)).status).toBe(401);
    expect((await post(device+'/redeem',{id,secret:code})).status).toBe(400);
    expect((await post(device+'/redeem',{id,secret})).status).toBe(409);
    const seen=await post(browser+'/inspect',{code},auth);
    expect(await seen.json()).toEqual({id,nodeId,fingerprint,expiresAt});
    const match={id,nodeId,code,fingerprint};
    expect((await post(browser+'/confirm',{...match,nodeId:'other'},auth)).status).toBe(404);
    expect((await post(browser+'/confirm',match,auth)).status).toBe(200);
    expect((await post(browser+'/confirm',match,auth)).status).toBe(404);
    expect((await post(device+'/redeem',{id,secret:'ab'.repeat(32)})).status).toBe(404);
    const results=await Promise.all([post(device+'/redeem',{id,secret}),post(device+'/redeem',{id,secret})]);
    expect(results.map(r=>r.status).sort()).toEqual([201,404]);
    const grant=await results.find(r=>r.status===201)!.json() as {nodeId:string;leaseId:string;token:string;expiresAt:number};
    const scope={nodeId:grant.nodeId,leaseId:grant.leaseId};
    expect(grant.nodeId).toBe(nodeId);
    expect(grant.token).not.toBe(secret);
    expect((await post(device+'/redeem',{id,secret})).status).toBe(404);
    expect((await app.request('/api/tunnel/stream',{headers:{authorization:'Bearer '+secret}})).status).toBe(401);
    const stream=await app.request('/api/tunnel/stream',{headers:{authorization:'Bearer '+grant.token}});
    expect(stream.status).toBe(200);
    await stream.body?.cancel();
    expect((await post(leases+'/revoke',scope,auth)).status).toBe(200);
    expect((await app.request('/api/tunnel/stream',{headers:{authorization:'Bearer '+grant.token}})).status).toBe(401);
  }finally{await runtime.close();db.close();}
});

it('expires confirmed requests, bounds attempts and does not recover a private proof after restart',async()=>{
  let now=123;
  const grant=vi.fn(async()=>1234);
  const newApp=()=>devicePairingRoutes({grant},async req=>req.headers.get('authorization')===auth?owner:undefined,()=>now);
  const app=newApp();
  const post=(route:string,body:object,authorization?:string)=>app.request(route,json(body,authorization));
  const started=await (await post(device+'/start',{nodeId})).json() as Start;
  const {id,code,fingerprint,secret}=started;
  expect((await post(browser+'/confirm',{id,nodeId,code,fingerprint},auth)).status).toBe(200);
  expect((await newApp().request(device+'/redeem',json({id,secret}))).status).toBe(404);
  now=started.expiresAt;
  expect((await post(device+'/redeem',{id,secret})).status).toBe(404);
  now--;
  expect((await post(device+'/redeem',{id,secret})).status).toBe(404);
  for(let i=0;i<18;i++)expect((await post(browser+'/inspect',{code},auth)).status).toBe(404);
  expect((await post(browser+'/inspect',{code},auth)).status).toBe(429);
  for(let i=0;i<24;i++)expect((await post(device+'/start',{nodeId})).status).toBe(201);
  expect((await post(device+'/start',{nodeId})).status).toBe(429);
  expect(grant).not.toHaveBeenCalled();
});
