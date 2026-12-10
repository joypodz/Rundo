import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {z} from 'zod';
import {prepareRateLimitFallbackIntent,type RateLimitFallbackIntentV1} from '@rundo/core';
import type {Principal} from '@rundo/protocol';
import type {SqliteRuntimeLedger} from '@rundo/db/runtime-ledger';
import type {HandoffRuntimeRegistration} from '../runtime/handoff-acp-worker.ts';
import {localOwnerRequest} from './acp-options.ts';

type Store=ReturnType<SqliteRuntimeLedger['openFallbackConsentRecords']>;
type Ticket={recipe:RateLimitFallbackIntentV1;deadline:number;current:()=>boolean};
const digest=z.string().regex(/^[0-9a-f]{64}$/);
const review=z.strictObject({approvalId:z.uuid(),actionDigest:digest,instruction:z.string().min(1).max(3000)});
const submit=z.strictObject({action:z.literal('approve-primary-and-record-only-v1'),digest});
const revoke=z.strictObject({action:z.literal('revoke-record-only-v1'),digest});
const disclosure='只批准原任务。本单据不会启动备用 Agent，升级后也不能据此自动启动。';

/** A separate, same-origin private API; no generic approval, channel signature or device
 * lease can write a record. No visitor can provide an executable, trusted revision or model. */
export function fallbackRecordRoutes(store:Store,owner:Principal,authenticate:(r:Request)=>Promise<Principal|undefined>,
  source:Readonly<{workspace:string;configurationRevision:string}>,registration:HandoffRuntimeRegistration,clock=Date.now){
  const app=new Hono<{Variables:{owner:Principal;taskId:string}}>(),tickets=new Map<string,Ticket>();
  const targetId=registration.manual!.rateLimitTarget!,scope=Object.freeze({tenant:owner.tenant,owner:owner.actor,threadId:'direct' as const,workspace:source.workspace});
  let watermark=0;
  const time=()=>watermark=Math.max(watermark,clock());
  const invalid=()=>({error:'单据未确认，请重新核对原任务和本机登记'});
  const project=(r:{digest:string;state:'recorded'|'revoked'})=>({recordOnly:true,backupCanStart:false,...r});
  app.use('*',async(c,next)=>{
    c.header('Cache-Control','no-store');c.header('X-Content-Type-Options','nosniff');
    const who=await authenticate(c.req.raw);
    if(!who||who.tenant!==owner.tenant||who.actor!==owner.actor)return c.json({error:'未授权'},401);
    if(!localOwnerRequest(c.req.raw,c.req.method==='POST'))return c.json({error:'仅允许本机同源所有者操作'},403);
    const id=z.uuid().safeParse(c.req.param('id'));
    if(!id.success)return c.json(invalid(),404);
    c.set('taskId',id.data);c.set('owner',who);
    return next();
  });
  app.use('*',bodyLimit({maxSize:16*1024,onError:c=>c.json(invalid(),413)}));
  app.get('/',c=>{
    const receipt=store.receipt(c.get('owner'),c.get('taskId'));
    return receipt?c.json(project(receipt)):c.json(invalid(),404);
  });
  app.post('/preview',async c=>{
    const body=review.safeParse(await c.req.json().catch(()=>null));
    if(!body.success)return c.json(invalid(),400);
    const id=c.get('taskId'),s=store.pending(c.get('owner'),id);
    const old=registration.manual?.source(scope,source.configurationRevision),target=registration.lookupTarget(scope,targetId);
    if(!s||s.workspace!==scope.workspace||s.approvalId!==body.data.approvalId||s.actionDigest!==body.data.actionDigest||
      !old||old.access!=='unrestricted'||!target||target.driverId!==registration.driverId||target.agentId!==targetId||
      target.enforcedAccess!=='unrestricted'||target.grant.owner!==owner.actor||target.grant.workspace!==scope.workspace||
      target.grant.root!==target.agent.cwd)return c.json(invalid(),409);
    const agentId=old.agentId,revision=target.revision;
    // The production source and target lookups recheck the actual filesystem pins; a stale
    // display label or a request-supplied executable is never evidence of registration.
    const current=()=>{
      const from=registration.manual?.source(scope,source.configurationRevision),to=registration.lookupTarget(scope,targetId);
      return from?.agentId===agentId&&from.access==='unrestricted'&&to===target&&to.revision===revision&&
        to.driverId===registration.driverId&&to.agentId===targetId&&to.enforcedAccess==='unrestricted'&&
        to.grant.owner===owner.actor&&to.grant.workspace===scope.workspace&&to.grant.root===to.agent.cwd;
    };
    try{
      const recipe:RateLimitFallbackIntentV1={v:1,...scope,sourceTaskId:id,sourceApprovalId:s.approvalId,sourceActionDigest:s.actionDigest,
        sourceAgentId:agentId,sourceRevision:source.configurationRevision,targetAgentId:targetId,targetRevision:revision,
        sourceModel:'agent-default',targetModel:'agent-default',access:'unrestricted',trigger:'sealed-429',maxAttempts:1,
        context:'none',instruction:body.data.instruction,expiresAt:s.expiresAt};
      const prepared=await prepareRateLimitFallbackIntent(recipe),now=time();
      for(const [key,t] of tickets)if(now>=t.deadline)tickets.delete(key);
      if(now>=s.expiresAt||c.req.raw.signal.aborted||!current())return c.json(invalid(),409);
      if(tickets.size>=32&&!tickets.has(prepared.digest))return c.json(invalid(),429);
      const deadline=Math.min(s.expiresAt,now+120_000);
      tickets.set(prepared.digest,{recipe:prepared.intent,deadline,current});
      return c.json({recordOnly:true,backupCanStart:false,disclosure,recipe:prepared.intent,digest:prepared.digest,reviewExpiresAt:deadline});
    }catch{return c.json(invalid(),409);}
  });
  app.post('/confirm',async c=>{
    const body=submit.safeParse(await c.req.json().catch(()=>null));
    if(!body.success)return c.json(invalid(),400);
    const who=c.get('owner'),id=c.get('taskId'),hash=body.data.digest,receipt=store.receipt(who,id);
    if(receipt)return receipt.digest===hash?c.json(project(receipt)):c.json(invalid(),409);
    const ticket=tickets.get(hash);
    if(!ticket||ticket.recipe.sourceTaskId!==id||ticket.deadline<=time())return c.json(invalid(),409);
    try{
      const result=await store.approve(who,ticket.recipe,hash,ledgerNow=>!c.req.raw.signal.aborted&&
        Math.max(ledgerNow,time())<ticket.deadline&&ticket.current());
      if(!result)return c.json(invalid(),409);
      tickets.delete(hash);return c.json(project(result));
    }catch{return c.json(invalid(),409);}
  });
  app.post('/revoke',async c=>{
    const body=revoke.safeParse(await c.req.json().catch(()=>null));
    if(!body.success)return c.json(invalid(),400);
    const result=store.revoke(c.get('owner'),c.get('taskId'),body.data.digest);
    return result?c.json(project(result)):c.json(invalid(),404);
  });
  return app;
}
