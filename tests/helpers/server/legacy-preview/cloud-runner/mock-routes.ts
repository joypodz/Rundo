import {createHash} from 'node:crypto';
import {Hono,type Context,type Env} from '../../../../../apps/server/test-dependencies.ts';
import {z} from '../../../../../apps/server/test-dependencies.ts';
import type {Task} from '../../../../../apps/server/test-dependencies.ts';
import {MockScheduleInstallation,type Principal} from '../../../../../apps/server/test-dependencies.ts';
import {proposeHostedPlan} from '../../../../../apps/server/src/cloud-runner/policy.ts';
import {maxMockDailyCredits,MockBudgetConflict,type MockHostedLeases} from './mock-leases.ts';
import type {MockCredentialRehearsal} from './mock-credential-rehearsal.ts';

const planRequest=z.strictObject({taskId:z.uuid(),seconds:z.number().int().min(10).max(60)});
const confirmation=z.strictObject({...planRequest.shape,approved:z.literal(true),
  actionDigest:z.string().regex(/^[a-f0-9]{64}$/)});
const marker=(name:string)=>createHash('sha256').update('rundo/mock-hosted/v1:'+name).digest('hex');

export function mockHostedRoutes<E extends Env>(who:(c:Context<E>)=>Principal,
  tasks:{get(actor:Principal,id:string):Task|undefined},leases:MockHostedLeases,credential?:MockCredentialRehearsal){
  const app=new Hono<E>();
  const provision=leases.fixedProvision();
  const limit=z.number().int().min(0).max(maxMockDailyCredits).nullable();
  const changeBudget=z.strictObject({expected:limit,limit});
  app.get('/v1/mock/hosted/budget',c=>{
    try{return c.json(leases.budget(who(c)));}catch{return c.json({error:'暂时无法读取模拟额度'},503);}
  });
  app.post('/v1/mock/hosted/budget',async c=>{
    try{
      const value=changeBudget.parse(await c.req.json());
      return c.json(leases.setBudget(who(c),value.expected,value.limit));
    }catch(error){
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'模拟额度格式无效'},400);
      if(error instanceof MockBudgetConflict)return c.json({error:'模拟额度已变更，请重新读取'},409);
      return c.json({error:'暂时无法保存模拟额度'},503);
    }
  });
  const plan=(actor:Principal,input:z.infer<typeof planRequest>)=>{
    const task=tasks.get(actor,input.taskId);
    if(!task||task.driverId!=='preview-mock'||!['cli','vscode','web'].includes(task.channel))return undefined;
    const venue={principal:actor,agentId:'preview-mock',workspaceId:'fixture-workspace',templateId:'fixture-template'};
    const intent={...venue,taskId:task.id,taskDigest:createHash('sha256').update(task.text).digest('hex'),
      cause:task.installation===MockScheduleInstallation?'schedule':'manual',mode:'readonly',
      limits:{seconds:input.seconds,maxCredits:input.seconds}};
    const policy={...venue,revision:marker('policy'),imageDigest:marker('image'),allowInteractive:false,
      limits:{seconds:60,maxCredits:60},creditsPerSecond:1};
    return {intent,policy,view:proposeHostedPlan(intent,policy)};
  };
  app.post('/v1/mock/hosted/plans',async c=>{
    try{
      const result=plan(who(c),planRequest.parse(await c.req.json()));
      return result?c.json({plan:result.view,mockOnly:true,providerStarted:false}):c.json({error:'模拟预约任务不存在'},404);
    }catch(error){
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'模拟预约计划格式无效'},400);
      return c.json({error:'暂时无法计算模拟预约'},503);
    }
  });
  app.post('/v1/mock/hosted/leases',async c=>{
    try{
      const input=confirmation.parse(await c.req.json()),actor=who(c);
      const result=plan(actor,input);
      if(!result)return c.json({error:'模拟预约任务不存在'},404);
      if(result.view.actionDigest!==input.actionDigest)return c.json({error:'模拟预约计划已变更'},409);
      // This explicit local confirmation only creates a synthetic reservation;
      // it does not approve the underlying task or a cloud provider.
      const lease=leases.acquire(actor,result.intent,result.policy,
        {actionDigest:input.actionDigest,decision:'approve',validUntil:Date.now()+30_000});
      return c.json({lease,providerStarted:false},lease.duplicate?200:201);
    }catch(error){
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'模拟预约需要明确确认'},400);
      if(error instanceof MockBudgetConflict)return c.json({error:'已达今日模拟额度；没有真实费用'},409);
      return c.json({error:'模拟预约不可用或达到配额'},409);
    }
  });
  app.post('/v1/mock/hosted/leases/:id/provision',async c=>{
    try{
      const id=z.uuid().parse(c.req.param('id'));
      const input=confirmation.parse(await c.req.json()),actor=who(c);
      const result=plan(actor,input);
      if(!result)return c.json({error:'模拟预约任务不存在'},404);
      if(result.view.actionDigest!==input.actionDigest)return c.json({error:'模拟预约计划已变更'},409);
      const resource=await provision.provision(actor,id,result.intent,result.policy,
        {actionDigest:input.actionDigest,decision:'approve',validUntil:Date.now()+30_000});
      return resource?c.json({resource,mockOnly:true,providerStarted:false}):c.json({error:'模拟资源不可用'},409);
    }catch(error){
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'模拟资源启动需要明确确认'},400);
      return c.json({error:'模拟资源启动未获本地授权'},409);
    }
  });
  app.get('/v1/mock/hosted/leases/:id/provision',c=>{
    const id=z.uuid().safeParse(c.req.param('id'));
    if(!id.success)return c.json({error:'模拟资源不存在'},404);
    const resource=provision.observe(who(c),id.data);
    return resource?c.json({resource,mockOnly:true,providerStarted:false}):c.json({error:'模拟资源不存在'},404);
  });
  const handoffPath='/v1/mock/hosted/leases/:id/browser-rehearsal';
  const handoffChoice=z.strictObject({handoffId:z.uuid(),revision:z.number().int().min(1).max(3),action:z.enum(['claim','resume'])});
  app.get(handoffPath,c=>{
    const id=z.uuid().safeParse(c.req.param('id'));
    const result=id.success?leases.mockBrowserHandoff(who(c),id.data):undefined;
    return result?c.json(result):c.json({error:'没有模拟接管记录'},404);
  });
  app.post(handoffPath,async c=>{
    try{
      const id=z.uuid().parse(c.req.param('id'));
      z.strictObject({approved:z.literal(true)}).parse(await c.req.json());
      return c.json(leases.beginMockBrowserHandoff(who(c),id));
    }catch(error){
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'请明确确认演练；不接收浏览器地址或凭据'},400);
      return c.json({error:'模拟接管只适用仍有效的模拟托管资源'},409);
    }
  });
  app.post(handoffPath+'/decision',async c=>{
    try{
      const id=z.uuid().parse(c.req.param('id')),input=handoffChoice.parse(await c.req.json());
      const result=leases.decideMockBrowserHandoff(who(c),id,input);
      return result?c.json(result):c.json({error:'没有模拟接管记录'},404);
    }catch(error){
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'模拟接管动作格式无效'},400);
      return c.json({error:'模拟接管状态已变化或租约结束'},409);
    }
  });
  if(credential){
    const rehearse=(consume:boolean)=>async(c:Context<E>)=>{
      try{
        const id=z.uuid().parse(c.req.param('id'));
        const input=confirmation.parse(await c.req.json()),actor=who(c);
        const prepared=plan(actor,input);
        if(!prepared||prepared.view.actionDigest!==input.actionDigest)
          return c.json({error:'模拟凭据演练未绑定原预约'},409);
        // A separate explicit fixture operation never injects credentials into the running task.
        const result=consume?await credential.consume(actor,id,prepared.view):credential.prepare(actor,id,prepared.view);
        return c.json(result);
      }catch(error){
        if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'模拟凭据仅接受预约确认，不接收真实密钥'},400);
        return c.json({error:'模拟凭据不在授权范围、已过期或已消费'},409);
      }
    };
    app.post('/v1/mock/hosted/leases/:id/credential-rehearsal',rehearse(false));
    app.post('/v1/mock/hosted/leases/:id/credential-rehearsal/consume',rehearse(true));
  }
  const state=(release:boolean)=>(c:Context<E>)=>{
    const id=z.uuid().safeParse(c.req.param('id'));
    if(!id.success)return c.json({error:'模拟预约不存在'},404);
    const result=release?leases.release(who(c),id.data):leases.observe(who(c),id.data);
    return result?c.json({lease:result,providerStarted:false}):c.json({error:'模拟预约不存在'},404);
  };
  app.get('/v1/mock/hosted/leases/:id',state(false));
  app.post('/v1/mock/hosted/leases/:id/release',state(true));
  return app;
}
