import {DatabaseSync} from 'node:sqlite';
import {expect,it} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {createLocalAcceptanceGrant} from '../../apps/server/src/security/local-acceptance.ts';

const origin='http://127.0.0.1:8991',endpoint='/v1/runtime/local-acceptance/connect';
const ownerToken='b1'.repeat(32);
const hooks={async bind(){return undefined;},onText(){}};

it('acceptance grants expire after five minutes and can be used exactly once',()=>{
  let now=1000;
  const grant=createLocalAcceptanceGrant(()=>now);
  const other=createLocalAcceptanceGrant(()=>now);
  expect(grant.redeem(other.code)).toBe(false);
  now+=299_999;
  expect(grant.redeem(grant.code)).toBe(true);
  expect(grant.redeem(grant.code)).toBe(false);
  now++;
  expect(other.redeem(other.code)).toBe(false);
});

it('does not mount acceptance login on the regular runtime',async()=>{
  const db=new DatabaseSync(':memory:');
  const runtime=createRuntimeApp({db,ownerToken,driverId:'local-acp',owner:{tenant:'local',actor:'owner'},hooks});
  try{
    runtime.bindLoopback(origin);
    expect((await runtime.app.request(origin+endpoint,{method:'POST'})).status).toBe(404);
  }finally{await runtime.close();db.close();}
});

it('restricts one-time acceptance login to the exact browser origin and returns no token on replay',async()=>{
  const db=new DatabaseSync(':memory:'),grant=createLocalAcceptanceGrant();
  const runtime=createRuntimeApp({db,ownerToken,driverId:'local-acp',owner:{tenant:'local',actor:'owner'},
    hooks,acceptanceRedeem:grant.redeem});
  const send=(headers:Record<string,string>,body:object={code:grant.code},url=origin+endpoint)=>
    runtime.app.request(url,{method:'POST',headers,body:JSON.stringify(body)});
  const same={origin,'sec-fetch-site':'same-origin','content-type':'application/json'};
  try{
    expect((await send(same)).status).toBe(403);
    runtime.bindLoopback(origin);
    for(const headers of [{...same,origin:'https://elsewhere.example'},{...same,'sec-fetch-site':'cross-site'},
      {...same,'content-type':'text/plain'}, {...same,origin:'null'}])
      expect((await send(headers)).status).toBe(403);
    expect((await send(same,{code:grant.code},'http://127.0.0.1:8992'+endpoint)).status).toBe(403);
    expect((await send(same,{code:grant.code,extra:true})).status).toBe(400);
    const replies=await Promise.all([send(same),send(same)]);
    expect(replies.map(rep=>rep.status).sort()).toEqual([200,409]);
    const accepted=replies.find(rep=>rep.status===200)!;
    expect(accepted.headers.get('cache-control')).toBe('no-store');
    expect(await accepted.json()).toEqual({token:ownerToken});
    const replay=await send(same);
    expect(replay.status).toBe(409);
    expect(await replay.text()).not.toContain(ownerToken);
  }finally{await runtime.close();db.close();}
});
