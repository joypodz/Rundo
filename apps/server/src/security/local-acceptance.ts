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

/** Both entry points use short-lived, same-origin tab sessions. The owner
 * token stays on disk. New process generations start with an empty session map. */
export function createDevBrowserAccess(sample=false,now:()=>number=()=>performance.now(),fake=false){
  return createBrowserAccess('dev',sample,now,fake);
}

export function createLocalBrowserAccess(){
  return createBrowserAccess('browser',false,()=>performance.now(),false);
}

function createBrowserAccess(mode:'dev'|'browser',sample:boolean,now:()=>number,fake:boolean){
  let current:ReturnType<typeof createLocalAcceptanceGrant>|undefined;
  // A desktop handoff must not consume the ordinary terminal link or put the draft in a URL.
  let desktop:{grant:ReturnType<typeof createLocalAcceptanceGrant>;draft?:string;select?:()=>string|undefined}|undefined;
  const sessions=new Map<string,number>();
  function issue(){
    current=createLocalAcceptanceGrant(now);
    return current.code;
  }
  function redeem(value:unknown){
    const handoff=desktop?.grant.redeem(value)?desktop:undefined;
    if(handoff)desktop=undefined;
    else{
      if(!current?.redeem(value))return;
      current=undefined;
    }
    let desktopTask:string|undefined;
    if(handoff?.select){
      try{desktopTask=handoff.select();}catch{return;}
      if(!desktopTask)return;
    }
    const token=randomBytes(32).toString('hex');
    for(const [key,until] of sessions)if(now()>=until)sessions.delete(key);
    if(sessions.size>=16)sessions.delete(sessions.keys().next().value!);
    sessions.set(digest(token).toString('hex'),now()+8*60*60_000);
    return {token,sample,fake,...(handoff?.draft?{desktopDraft:handoff.draft}:{}),...(desktopTask?{desktopTask}:{})};
  }
  function accepts(token:string,request:Request,origin:string|undefined){
    if(!origin||new URL(request.url).origin!==origin||
      request.headers.get('sec-fetch-site')!=='same-origin'||!/^[a-f0-9]{64}$/.test(token))return false;
    const found=sessions.get(digest(token).toString('hex'));
    return found!==undefined&&now()<found;
  }
  return Object.freeze({mode,issue,redeem,accepts,
    issueDesktop(draft?:string,select?:()=>string|undefined){
      if(select&&draft!==undefined)throw Error('请选择活动或草稿');
      desktop={grant:createLocalAcceptanceGrant(now),draft,select};
      return desktop.grant.code;
    },
    revokeDesktop(){desktop=undefined;},
  });
}

export function mountBrowserAccess(app:Hono,access:ReturnType<typeof createDevBrowserAccess>,origin:()=>string|undefined){
  app.post('/v1/runtime/'+access.mode+'/connect',bodyLimit({maxSize:256,onError:c=>c.json({error:'无效连接'},413)}),async c=>{
    c.header('Cache-Control','no-store');
    c.header('X-Content-Type-Options','nosniff');
    const loopback=origin();
    if(!loopback||new URL(c.req.url).origin!==loopback||c.req.header('origin')!==loopback||
      c.req.header('sec-fetch-site')!=='same-origin'||c.req.header('content-type')!=='application/json')
      return c.json({error:'仅允许本机同源连接'},403);
    const value:unknown=await c.req.json().catch(()=>undefined);
    if(!value||typeof value!=='object'||Object.keys(value).length!==1||!('code' in value))
      return c.json({error:'无效连接'},400);
    const browser=access.redeem(value.code);
    return browser?c.json(browser):c.json({error:'登录链接已失效'},409);
  });
}
