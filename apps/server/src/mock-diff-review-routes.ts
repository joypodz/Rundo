import {Hono,type Context,type Env} from 'hono';
import type {Ledger} from '@rundo/db';
import type {Principal} from '@rundo/protocol';
import {z} from 'zod';

const prefix='/v1/tasks/:id/artifacts/:artifact/mock-review';
const params=z.object({id:z.uuid(),artifact:z.uuid()});
const decision=z.strictObject({
  reviewId:z.uuid(),actionDigest:z.string().regex(/^[a-f0-9]{64}$/),decision:z.enum(['approved','rejected']),
});
export function mockDiffReviewRoutes<E extends Env>(
  who:(c:Context<E>)=>Principal,
  ledger:Pick<Ledger,'requestMockDiffReview'|'decideMockDiffReview'>,
){
  const app=new Hono<E>();
  app.post(prefix,c=>{
    const p=params.safeParse(c.req.param());
    if(!p.success)return c.json({error:'差异产物不存在'},404);
    try{
      const review=ledger.requestMockDiffReview(who(c),p.data.id,p.data.artifact);
      return review?c.json(review):c.json({error:'差异产物不存在'},404);
    }catch{return c.json({error:'模拟差异审查暂时不可用'},503);}
  });
  app.post(prefix+'/decision',async c=>{
    const p=params.safeParse(c.req.param());
    if(!p.success)return c.json({error:'模拟差异审查不存在'},404);
    try{
      const input=decision.parse(await c.req.json()),d=p.data;
      const result=ledger.decideMockDiffReview(who(c),d.id,d.artifact,input.reviewId,input.actionDigest,input.decision);
      if(result.outcome==='missing')return c.json({error:'模拟差异审查不存在'},404);
      if(result.outcome==='conflict')return c.json({error:'模拟差异审查已关闭或摘要不匹配'},409);
      return c.json({review:result.review,mockOnly:true,applied:false});
    }catch(error){
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'模拟差异决定格式无效'},400);
      return c.json({error:'模拟差异审查暂时不可用'},503);
    }
  });
  return app;
}
