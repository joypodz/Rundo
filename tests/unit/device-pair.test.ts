import {expect,it,vi} from 'vitest';
import {devicePair} from '../../apps/cli/src/commands/device-pair.ts';

const origin='https://fixture.invalid',nodeId='sample-device',now=1234;
const id='f12143ce-978b-4aaf-8582-a7ee9334a90c',leaseId='858184ef-ab0d-45b7-9c39-5e95e93069e9';
const secret='ab'.repeat(32),token='ba'.repeat(32),code='023789',fingerprint='feab01abfe01';
const offer={id,nodeId,code,fingerprint,secret,expiresAt:now};
const grant={nodeId,leaseId,token,expiresAt:now};

it('shows only human review information and redeems once after confirmation on the same HTTPS origin',async()=>{
  const requests:string[]=[];
  const request:typeof fetch=async(url,init)=>{
    const path=String(url);requests.push(path);
    expect(init?.redirect).toBe('error');
    if(path.endsWith('/start')){
      expect(JSON.parse(String(init?.body))).toEqual({nodeId});
      return Response.json(offer,{status:201});
    }
    expect(JSON.parse(String(init?.body))).toEqual({id,secret});
    return Response.json(grant,{status:201});
  };
  const review=vi.fn(async()=>{
    expect(requests).toEqual([origin+'/api/device-pairing/start']);
  });
  expect(await devicePair(origin,nodeId,{request,review})).toEqual(grant);
  expect(review).toHaveBeenCalledExactlyOnceWith({nodeId,code,fingerprint},expect.any(AbortSignal));
  expect(requests).toEqual([origin+'/api/device-pairing/start',origin+'/api/device-pairing/redeem']);
});

it('never redeems denied review or accepts an insecure origin or mismatched response',async()=>{
  const review=vi.fn(async()=>{throw Error('stop');});
  const request=vi.fn(async()=>Response.json(offer,{status:201}));
  await expect(devicePair(origin,nodeId,{request,review})).rejects.toThrow('stop');
  await expect(devicePair('http://fixture.invalid',nodeId,{request,review})).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
  const wrong=vi.fn(async()=>Response.json({...offer,nodeId:'other-device'},{status:201}));
  const never=vi.fn();
  await expect(devicePair(origin,nodeId,{request:wrong,review:never})).rejects.toThrow();
  expect(never).not.toHaveBeenCalled();
});
