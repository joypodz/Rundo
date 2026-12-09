import {createHash,randomBytes,randomInt,randomUUID,timingSafeEqual} from 'node:crypto';
import type {Principal} from '@rundo/protocol';
import type {TunnelStore} from '@rundo/db/tunnel-store';
import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {z} from 'zod';

const node=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/);
const challenge=z.uuid();
const pairingCode=z.string().regex(/^[0-9]{6}$/);
const proof=z.string().regex(/^[a-f0-9]{64}$/);
const expiresIn=120_000,capacity=48,windowMs=60_000;
const devicePath='/api/device-pairing',ownerPath='/v1/runtime/devices/pairing';
const digest=(value:string)=>createHash('sha256').update(value).digest();
type Pending={
  nodeId:string; id:string; fingerprint:string; proofHash:Buffer; code:string; expiresAt:number; owner?:Principal;
};

function allowance(cap:number){
  let since=-Infinity,used=0;
  return (now:number)=>{
    if(now-since>=windowMs){since=now;used=0;}
    if(used>=cap)return false;
    used++;return true;
  };
}

/** Ephemeral by design: restart invalidates incomplete pairing, not the durable scoped lease. */
export function devicePairingRoutes(store:Pick<TunnelStore,'grant'>,
  authenticate:(request:Request)=>Promise<Principal|undefined>,clock=Date.now){
  const app=new Hono<{Variables:{pairOwner:Principal}}>();
  const pending=new Map<string,Pending>(),codes=new Map<string,string>();
  const allowStart=allowance(24),allowOwnerMatch=allowance(18);
  let now=-Infinity;
  const remove=(entry:Pending)=>{pending.delete(entry.id);codes.delete(entry.code);};
  const tick=()=>{
    now=Math.max(now,clock());
    for(const p of pending.values())if(p.expiresAt<=now)remove(p);
    return now;
  };
  for(const path of [devicePath,ownerPath]){
    app.use(path+'/*',async(c,next)=>{
      c.header('Cache-Control','no-store');
      c.header('X-Content-Type-Options','nosniff');
      // Disallow browser simple-request form/plain submissions to the device endpoint.
      if(c.req.method==='POST'&&!/^application\/json(?:;|$)/i.test(c.req.header('Content-Type')??''))
        return c.json({error:'需要 JSON 请求'},415);
      await next();
    });
  }
  app.use(ownerPath+'/*',async(c,next)=>{
    const owner=await authenticate(c.req.raw);
    if(!owner)return c.json({error:'未授权'},401);
    c.set('pairOwner',Object.freeze({tenant:owner.tenant,actor:owner.actor}));
    return next();
  });
  for(const path of [devicePath,ownerPath])app.use(path+'/*',
    bodyLimit({maxSize:1024,onError:c=>c.json({error:'请求过大'},413)}));
  app.post(devicePath+'/start',async c=>{
    const body=z.strictObject({nodeId:node}).safeParse(await c.req.json().catch(()=>null));
    if(!body.success)return c.json({error:'配对请求无效'},400);
    const now=tick();
    if(!allowStart(now)||pending.size>=capacity)return c.json({error:'暂时无法开始配对'},429);
    const secret=randomBytes(32).toString('hex'),id=randomUUID(),proofHash=digest(secret);
    let pin='';
    // Never issue a code already pending; keep even entropy retries bounded.
    for(let i=0;i<8;i++){
      const candidate=String(randomInt(1_000_000)).padStart(6,'0');
      if(!codes.has(candidate)){pin=candidate;break;}
    }
    if(!pin)return c.json({error:'暂时无法开始配对'},429);
    const entry={id,nodeId:body.data.nodeId,fingerprint:proofHash.toString('hex').slice(0,12),
      proofHash,code:pin,expiresAt:now+expiresIn};
    pending.set(id,entry);codes.set(pin,id);
    // Device keeps this proof private. Only the six digits and fingerprint are used for human matching.
    return c.json({id,nodeId:entry.nodeId,code:pin,fingerprint:entry.fingerprint,secret,expiresAt:entry.expiresAt},201);
  });
  app.post(ownerPath+'/inspect',async c=>{
    const body=z.strictObject({code:pairingCode}).safeParse(await c.req.json().catch(()=>null));
    if(!body.success)return c.json({error:'配对请求无效'},400);
    if(!allowOwnerMatch(tick()))return c.json({error:'配对尝试过多'},429);
    const entry=pending.get(codes.get(body.data.code)??'');
    if(!entry||entry.owner)return c.json({error:'配对请求不可用'},404);
    return c.json({id:entry.id,nodeId:entry.nodeId,fingerprint:entry.fingerprint,expiresAt:entry.expiresAt});
  });
  app.post(ownerPath+'/confirm',async c=>{
    const body=z.strictObject({id:challenge,code:pairingCode,nodeId:node,fingerprint:z.string().regex(/^[a-f0-9]{12}$/)}).
      safeParse(await c.req.json().catch(()=>null));
    if(!body.success)return c.json({error:'配对请求无效'},400);
    if(!allowOwnerMatch(tick()))return c.json({error:'配对尝试过多'},429);
    const {id,code,nodeId,fingerprint}=body.data,entry=pending.get(id);
    if(!entry||entry.owner||entry.code!==code||entry.nodeId!==nodeId||entry.fingerprint!==fingerprint)
      return c.json({error:'配对请求不可用'},404);
    entry.owner=c.get('pairOwner');
    return c.json({confirmed:true});
  });
  app.post(devicePath+'/redeem',async c=>{
    const body=z.strictObject({id:challenge,secret:proof}).safeParse(await c.req.json().catch(()=>null));
    if(!body.success)return c.json({error:'配对请求无效'},400);
    tick();
    const entry=pending.get(body.data.id);
    if(!entry||!timingSafeEqual(entry.proofHash,digest(body.data.secret)))return c.json({error:'配对请求不可用'},404);
    if(!entry.owner)return c.json({pending:true},409);
    // Consume before the async database call so concurrent or ambiguous redemptions cannot mint another token.
    remove(entry);
    const scope={nodeId:entry.nodeId,leaseId:randomUUID()},token=randomBytes(32).toString('hex');
    try{
      const expiresAt=await store.grant(scope,token,entry.owner);
      return c.json({...scope,token,expiresAt},201);
    }catch{return c.json({error:'未能签发设备租约；请重新配对'},409);}
  });
  return app;
}
