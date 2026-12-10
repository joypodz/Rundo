import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {z} from 'zod';
import {prepareRateLimitFallbackIntent,type RateLimitFallbackIntentV1} from '@rundo/core';
import {fallbackLaunchDigest,type SqliteRuntimeLedger} from '@rundo/db/runtime-ledger';
import type {Principal} from '@rundo/protocol';
import type {HandoffRuntimeRegistration} from '../runtime/handoff-acp-worker.ts';
import {fallbackProfiles,sameFallbackProfiles} from '../session/authorized-fallback.ts';
import {localOwnerRequest} from './acp-options.ts';

const digest=z.string().regex(/^[a-f0-9]{64}$/);
const review=z.strictObject({approvalId:z.uuid(),actionDigest:digest,instruction:z.string().min(1).max(3000)});
const action='approve-primary-and-authorize-one-fallback-v1' as const;
const confirm=z.strictObject({action:z.literal(action),digest});
const revoke=z.strictObject({action:z.literal('revoke-one-fallback-v1'),digest});
const disclosure='批准原任务，并仅在原进程已确认限流且退出后，允许指定备用 Agent 在同一工作区以本机用户权限启动一次。仅发送下列原样指令；不传递旧输出、产物或私有规则。启动后无法撤回。';
type Enrollment=Readonly<{workspace:string;configurationRevision:string}>;

export function fallbackLaunchRoutes(grants:ReturnType<SqliteRuntimeLedger['openFallbackLaunches']>,owner:Principal,
  authenticate:(req:Request)=>Promise<Principal|undefined>,source:Enrollment,reg:HandoffRuntimeRegistration,clock=Date.now){
  const app=new Hono<{Variables:{id:string}}>(),tickets=new Map<string,{recipe:RateLimitFallbackIntentV1;deadline:number}>();
  let high=0;const now=()=>high=Math.max(high,clock()),invalid={error:'未授权备用启动；请核对任务、有效期和本机登记'};
  app.use('*',async(c,next)=>{
    c.header('Cache-Control','no-store');c.header('X-Content-Type-Options','nosniff');
    const who=await authenticate(c.req.raw);
    if(!who||who.tenant!==owner.tenant||who.actor!==owner.actor)return c.json({error:'未授权'},401);
    if(!localOwnerRequest(c.req.raw,c.req.method==='POST'))return c.json(invalid,403);
    const id=z.uuid().safeParse(c.req.param('id'));if(!id.success)return c.json(invalid,404);
    c.set('id',id.data);return next();
  });
  app.use('*',bodyLimit({maxSize:16*1024,onError:c=>c.json(invalid,413)}));
  app.get('/',c=>{
    const id=c.get('id'),r=grants.receipt(owner,id);
    if(r)return c.json(r);
    const s=grants.pending(owner,id);
    return s?.workspace===source.workspace&&fallbackProfiles(owner,source,reg)?c.json({state:'available'}):c.json(invalid,404);
  });
  app.post('/preview',async c=>{
    const body=review.safeParse(await c.req.json().catch(()=>null));if(!body.success)return c.json(invalid,400);
    const id=c.get('id'),s=grants.pending(owner,id),p=fallbackProfiles(owner,source,reg);
    if(!s||!p||s.workspace!==source.workspace||s.approvalId!==body.data.approvalId||s.actionDigest!==body.data.actionDigest)return c.json(invalid,409);
    try{
      const result=await prepareRateLimitFallbackIntent({v:1,...p.scope,sourceTaskId:id,sourceApprovalId:s.approvalId,
        sourceActionDigest:s.actionDigest,sourceAgentId:p.from.agentId,sourceRevision:source.configurationRevision,
        targetAgentId:p.to.agentId,targetRevision:p.to.revision,sourceModel:'agent-default',targetModel:'agent-default',
        access:'unrestricted',trigger:'sealed-429',maxAttempts:1,context:'none',instruction:body.data.instruction,expiresAt:s.expiresAt});
      const at=now(),hash=fallbackLaunchDigest(result.digest);
      if(c.req.raw.signal.aborted||at>=s.expiresAt||!sameFallbackProfiles(owner,result.intent,source,reg))return c.json(invalid,409);
      for(const [key,t] of tickets)if(at>=t.deadline)tickets.delete(key);
      if(tickets.size>=32&&!tickets.has(hash))return c.json(invalid,429);
      const deadline=Math.min(s.expiresAt,at+120000);
      tickets.set(hash,{recipe:result.intent,deadline});
      return c.json({action,digest:hash,recipe:result.intent,disclosure,reviewExpiresAt:deadline});
    }catch{return c.json(invalid,409);}
  });
  app.post('/confirm',async c=>{
    const body=confirm.safeParse(await c.req.json().catch(()=>null));if(!body.success)return c.json(invalid,400);
    const id=c.get('id'),hash=body.data.digest,old=grants.receipt(owner,id);
    if(old)return old.digest===hash?c.json(old):c.json(invalid,409);
    const t=tickets.get(hash);
    if(!t||t.recipe.sourceTaskId!==id||now()>=t.deadline)return c.json(invalid,409);
    try{
      const r=await grants.approve(owner,t.recipe,hash,at=>!c.req.raw.signal.aborted&&Math.max(now(),at)<t.deadline);
      if(!r)return c.json(invalid,409);tickets.delete(hash);return c.json(r);
    }catch{return c.json(invalid,409);}
  });
  app.post('/revoke',async c=>{
    const body=revoke.safeParse(await c.req.json().catch(()=>null));if(!body.success)return c.json(invalid,400);
    const r=grants.revoke(owner,c.get('id'),body.data.digest);
    return r==='too-late'?c.json({error:'备用进程启动许可已使用；撤销无法召回已开始的操作'},409):r?c.json(r):c.json(invalid,404);
  });
  return app;
}
