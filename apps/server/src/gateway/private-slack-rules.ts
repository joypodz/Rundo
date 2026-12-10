import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {z} from 'zod';
import type {Principal} from '@rundo/protocol';
import type {SqliteRuntimeLedger} from '@rundo/db/runtime-ledger';
import {localOwnerRequest} from './acp-options.ts';

type Store=NonNullable<ReturnType<SqliteRuntimeLedger['openPrivateSlackRules']>>;
const decision=z.strictObject({approvalId:z.uuid(),actionDigest:z.string().regex(/^[a-f0-9]{64}$/),decision:z.enum(['approve','reject'])});

/** Never mounted in a channel, tunnel or generic task router. Only the local owner can see the signed original and compiled prompt. */
export function privateSlackRuleRoutes(store:Store,authenticate:(r:Request)=>Promise<Principal|undefined>){
  const app=new Hono<{Variables:{owner:Principal}}>(),error={error:'未能核对已登记工作区与原始审批'};
  app.use('*',async(c,next)=>{
    c.header('Cache-Control','no-store');c.header('X-Content-Type-Options','nosniff');
    const who=await authenticate(c.req.raw);
    if(!who)return c.json({error:'未授权'},401);
    if(!localOwnerRequest(c.req.raw,c.req.method==='POST'))return c.json({error:'仅允许本机同源所有者操作'},403);
    c.set('owner',who);await next();
  });
  app.use('*',bodyLimit({maxSize:1024,onError:c=>c.json(error,413)}));
  app.get('/',c=>c.json({items:store.list(c.get('owner'))}));
  app.get('/:id',c=>{
    const id=z.uuid().safeParse(c.req.param('id'));
    if(!id.success)return c.json(error,404);
    const review=store.review(c.get('owner'),id.data);
    return review?c.json({review}):c.json(error,409);
  });
  app.post('/:id/decision',async c=>{
    const id=z.uuid().safeParse(c.req.param('id')),body=decision.safeParse(await c.req.json().catch(()=>null));
    if(!id.success||!body.success)return c.json(error,400);
    try{return store.decide(c.get('owner'),id.data,body.data)?c.json({recorded:true}):c.json(error,409);}
    catch{return c.json(error,409);}
  });
  return app;
}
