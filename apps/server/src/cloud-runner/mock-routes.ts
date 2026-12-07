import {createHash} from 'node:crypto';
import {Hono,type Context,type Env} from 'hono';
import {z} from 'zod';
import type {Task} from '@rundo/db';
import {MockScheduleInstallation,type Principal} from '@rundo/protocol';
import {proposeHostedPlan} from './policy.ts';
import type {MockHostedLeases} from './mock-leases.ts';

const planRequest=z.strictObject({taskId:z.uuid(),seconds:z.number().int().min(10).max(60)});
const confirmation=z.strictObject({...planRequest.shape,approved:z.literal(true),
  actionDigest:z.string().regex(/^[a-f0-9]{64}$/)});
const marker=(name:string)=>createHash('sha256').update('rundo/mock-hosted/v1:'+name).digest('hex');

export function mockHostedRoutes<E extends Env>(who:(c:Context<E>)=>Principal,
  tasks:{get(actor:Principal,id:string):Task|undefined},leases:MockHostedLeases){
  const app=new Hono<E>();
  const provision=leases.fixedProvision();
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
