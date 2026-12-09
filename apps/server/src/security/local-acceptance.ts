import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import type {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';

const codePattern=/^[a-f0-9]{48}$/;
const validCode=(value:unknown):value is string=>typeof value==='string'&&codePattern.test(value);
const digest=(value:string)=>createHash('sha256').update(value).digest();

export function createLocalAcceptanceGrant(now:()=>number=()=>performance.now()){
  const code=randomBytes(24).toString('hex'),expected=digest(code),expires=now()+300_000;
  let used=false;
  return Object.freeze({code,redeem(value:unknown){
    if(used||now()>=expires||!validCode(value)||!timingSafeEqual(digest(value),expected))return false;
    used=true;
    return true;
  }});
}

export function mountLocalAcceptance(app:Hono,redeem:(value:unknown)=>boolean,ownerToken:string,origin:()=>string|undefined){
  const path='/v1/runtime/local-acceptance/connect';
  app.post(path,bodyLimit({maxSize:256,onError:c=>c.json({error:'无效连接'},413)}),async c=>{
    c.header('Cache-Control','no-store');
    c.header('X-Content-Type-Options','nosniff');
    const expected=origin();
    // The grant is delivered in a fragment, not a URL sent to the server or
    // a reusable bearer. Only a browser on the bound loopback may redeem it.
    if(!expected||new URL(c.req.url).origin!==expected||c.req.header('origin')!==expected||
      c.req.header('sec-fetch-site')!=='same-origin'||c.req.header('content-type')!=='application/json')
      return c.json({error:'仅允许本机同源连接'},403);
    const value:unknown=await c.req.json().catch(()=>undefined);
    if(!value||typeof value!=='object'||Object.keys(value).length!==1||!('code' in value))
      return c.json({error:'无效连接'},400);
    if(!redeem(value.code))return c.json({error:'验收链接已失效'},409);
    return c.json({token:ownerToken});
  });
}
