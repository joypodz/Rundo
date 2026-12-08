import {Hono,type Context,type Env} from '../../../../apps/server/test-dependencies.ts';
import {z} from '../../../../apps/server/test-dependencies.ts';
import {MockWorkspaceRiskRequest,type Principal} from '../../../../apps/server/test-dependencies.ts';
import type {Ledger} from '../../../../apps/server/test-dependencies.ts';

const Open=z.strictObject({requestId:z.uuid(),action:MockWorkspaceRiskRequest});
const Decide=z.strictObject({digest:z.string().regex(/^[a-f0-9]{64}$/),decision:z.enum(['acknowledged','rejected'])});

export function mockRiskReviewRoutes<E extends Env>(
  who:(c:Context<E>)=>Principal,
  ledger:Pick<Ledger,'listMockRiskReviews'|'openMockRiskReview'|'decideMockRiskReview'>,
){
  const app=new Hono<E>();
  app.get('/v1/tasks/:id/risk-reviews',c=>{
    const task=z.uuid().safeParse(c.req.param('id'));
    const reviews=task.success?ledger.listMockRiskReviews(who(c),task.data):undefined;
    return reviews?c.json({reviews}):c.json({error:'模拟任务不存在'},404);
  });
  app.post('/v1/tasks/:id/risk-reviews',async c=>{
    try{
      const task=z.uuid().parse(c.req.param('id'));
      const {requestId,action}=Open.parse(await c.req.json());
      const result=ledger.openMockRiskReview(who(c),task,requestId,action);
      if(result.outcome==='missing')return c.json({error:'模拟任务不存在'},404);
      if(result.outcome==='conflict')return c.json({error:'模拟预检记录冲突或达到上限'},409);
      if(result.outcome==='not-required')return c.json({error:'该预检不需要模拟审查'},409);
      return c.json({review:result.review},result.outcome==='created'?201:200);
    }catch(error){
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'模拟风险记录格式无效'},400);
      return c.json({error:'暂时无法记录模拟风险'},503);
    }
  });
  app.post('/v1/tasks/:id/risk-reviews/:review/decision',async c=>{
    try{
      const task=z.uuid().parse(c.req.param('id')),review=z.uuid().parse(c.req.param('review'));
      const {digest,decision}=Decide.parse(await c.req.json());
      const result=ledger.decideMockRiskReview(who(c),task,review,digest,decision);
      if(result.outcome==='missing')return c.json({error:'模拟风险记录不存在'},404);
      if(result.outcome==='conflict')return c.json({error:'审查摘要不匹配，或记录已处理、已过期'},409);
      return c.json({review:result.review});
    }catch(error){
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'模拟风险决定格式无效'},400);
      return c.json({error:'暂时无法保存模拟风险决定'},503);
    }
  });
  return app;
}
