import {Hono,type Context,type Env} from '../../../../apps/server/test-dependencies.ts';
import {z} from '../../../../apps/server/test-dependencies.ts';
import {MockWebDirectRequest,MockWebProjectId,MockWebProjectTask,MockWebReferencedTask,MockWebPlanCreate,MockWebPlanEdit,MockWebPlanConfirm,type Principal} from '../../../../apps/server/test-dependencies.ts';
import {Conflict} from '../../../../apps/server/test-dependencies.ts';
import type {ControlPlane} from './control-plane.ts';

export function mockWebPlanRoutes<E extends Env>(who:(c:Context<E>)=>Principal,api:ControlPlane,readAgents?:()=>Promise<unknown[]>){
  const app=new Hono<E>();
  const failure=(c:Context<E>,error:unknown)=>{
    if(error instanceof SyntaxError||error instanceof z.ZodError)return c.json({error:'模拟计划格式无效'},400);
    if(error instanceof Conflict)return c.json({error:'模拟计划有冲突'},409);
    return c.json({error:'模拟计划暂不可用'},503);
  };
  app.post('/v1/mock/web-direct',async c=>{
    try{
      const input=MockWebDirectRequest.parse(await c.req.json());
      const result=api.ledger.receiveWebDirect(who(c),input.requestId,input.prompt,api.approvalPolicy);
      return c.json(result,result.duplicate?200:201);
    }catch(error){return failure(c,error);}
  });
  if(readAgents)app.post('/v1/mock/web-referenced-task',async c=>{
    try{
      const input=MockWebReferencedTask.parse(await c.req.json()),agents=await readAgents();
      if(!agents.some(row=>row&&typeof row==='object'&&'name' in row&&row.name===input.agent))
        return c.json({error:'此 Agent 未登记，任务未接单'},409);
      const result=api.ledger.receiveWebReferenced(who(c),input,api.approvalPolicy);
      return c.json(result,result.duplicate?200:201);
    }catch(error){return failure(c,error);}
  });
  const projectPath='/v1/mock/web-project-tasks';
  app.post(projectPath,async c=>{
    try{
      const input=MockWebProjectTask.parse(await c.req.json());
      const result=api.ledger.receiveWebProject(who(c),input,api.approvalPolicy);
      return c.json(result,result.duplicate?200:201);
    }catch(error){return failure(c,error);}
  });
  app.get('/v1/mock/web-project-artifacts',c=>{
    try{
      const projectId=MockWebProjectId.parse(c.req.query('projectId'));
      return c.json({projectId,artifacts:api.ledger.webProjectArtifacts(who(c),projectId)});
    }catch(error){return failure(c,error);}
  });
  app.get(projectPath+'/:id/context',c=>{
    try{
      const id=z.uuid().parse(c.req.param('id'));
      const artifacts=api.ledger.webProjectContext(who(c),id);
      return artifacts?c.json({artifacts}):c.json({error:'项目任务不存在'},404);
    }catch(error){return failure(c,error);}
  });
  app.get(projectPath, c=>{
    try{
      const projectId=MockWebProjectId.parse(c.req.query('projectId'));
      const after=c.req.query('after')??'';
      if(after&&!z.uuid().safeParse(after).success)return c.json({error:'无效任务游标'},400);
      const rows=api.ledger.webProjectTasks(who(c),projectId,after),tasks=rows.slice(0,30);
      return c.json({tasks,nextAfter:rows.length>30?tasks.at(-1)?.id??null:null,projectId});
    }catch(error){return failure(c,error);}
  });
  const watchdogPath='/v1/mock/web-watchdog-setting';
  const watchdogChoice=z.strictObject({enabled:z.boolean(),revision:z.number().int().nonnegative().safe()});
  app.get(watchdogPath,c=>c.json({setting:api.ledger.webMockWatchdogSetting(who(c)),mockOnly:true}));
  app.post(watchdogPath,async c=>{
    try{
      const {enabled,revision}=watchdogChoice.parse(await c.req.json());
      return c.json({setting:api.ledger.setWebMockWatchdogSetting(who(c),enabled,revision),mockOnly:true});
    }catch(error){return failure(c,error);}
  });
  const actionPath='/v1/mock/web-action-setting';
  const actionChoice=z.strictObject({limit:z.number().int().min(1).max(30),revision:z.number().int().nonnegative().safe()});
  app.get(actionPath,c=>c.json({setting:api.ledger.webMockActionSetting(who(c)),mockOnly:true}));
  app.post(actionPath,async c=>{
    try{
      const {limit,revision}=actionChoice.parse(await c.req.json());
      return c.json({setting:api.ledger.setWebMockActionSetting(who(c),limit,revision),mockOnly:true});
    }catch(error){return failure(c,error);}
  });
  const stepsPath='/v1/mock/web-step-setting';
  const stepChoice=z.strictObject({
    allowed:z.array(z.enum(['inspect','prepare','check'])).min(1).max(3).refine(a=>new Set(a).size===a.length),
    revision:z.number().int().nonnegative().safe(),
  });
  if(api.allowMockChildren){
    app.get(stepsPath,c=>c.json({setting:api.ledger.webMockStepSetting(who(c)),mockOnly:true}));
    app.post(stepsPath,async c=>{
      try{
        const {allowed,revision}=stepChoice.parse(await c.req.json());
        return c.json({setting:api.ledger.setWebMockStepSetting(who(c),allowed,revision),mockOnly:true});
      }catch(error){return failure(c,error);}
    });
  }
  const depthPath='/v1/mock/web-depth-setting';
  const depthChoice=z.strictObject({depth:z.union([z.literal(1),z.literal(2)]),revision:z.number().int().nonnegative().safe()});
  if(api.allowMockChildren){
    app.get(depthPath,c=>c.json({setting:api.ledger.webDepthSetting(who(c)),mockOnly:true}));
    app.post(depthPath,async c=>{
      try{
        const {depth,revision}=depthChoice.parse(await c.req.json());
        return c.json({setting:api.ledger.setWebDepthSetting(who(c),depth,revision),mockOnly:true});
      }catch(error){return failure(c,error);}
    });
  }
  const composerPath='/v1/mock/web-composer-default';
  const composer=z.strictObject({mode:z.enum(['manual','direct','plan']),revision:z.number().int().nonnegative().safe()});
  const composerView=(setting:ReturnType<typeof api.ledger.webComposerDefault>)=>({
    setting,mockOnly:true,planAvailable:api.allowMockChildren,
    effectiveMode:setting.mode==='plan'&&!api.allowMockChildren?'manual':setting.mode,
  });
  app.get(composerPath,c=>c.json(composerView(api.ledger.webComposerDefault(who(c)))));
  app.post(composerPath,async c=>{
    try{
      const input=composer.parse(await c.req.json());
      if(input.mode==='plan'&&!api.allowMockChildren)return c.json({error:'此预览未开启模拟分派计划'},409);
      return c.json(composerView(api.ledger.setWebComposerDefault(who(c),input.mode,input.revision)));
    }catch(error){return failure(c,error);}
  });
  const settingPath='/v1/mock/web-approval-setting';
  const setting=z.strictObject({mode:z.enum(['inherit','strict']),revision:z.number().int().nonnegative().safe()});
  app.get(settingPath,c=>c.json({setting:api.ledger.webApprovalSetting(who(c)),mockOnly:true}));
  app.post(settingPath,async c=>{
    try{
      const input=setting.parse(await c.req.json());
      return c.json({setting:api.ledger.setWebApprovalSetting(who(c),input.mode,input.revision),mockOnly:true});
    }catch(error){return failure(c,error);}
  });
  const path='/v1/mock/web-plans';
  app.post(path,async c=>{
    if(!api.allowMockChildren)return c.json({error:'当前预览未启用模拟子任务'},404);
    try{
      const result=api.ledger.createWebPlan(who(c),MockWebPlanCreate.parse(await c.req.json()));
      return result?c.json(result,result.duplicate?200:201):c.json({error:'模拟计划请求冲突或已达到容量'},409);
    }catch(error){return failure(c,error);}
  });
  app.get(path+'/:id',c=>{
    const id=z.uuid().safeParse(c.req.param('id'));
    const result=id.success?api.ledger.readWebPlan(who(c),id.data):undefined;
    return result?c.json({plan:result}):c.json({error:'模拟计划不存在'},404);
  });
  app.post(path+'/:id/edit',async c=>{
    try{
      const id=z.uuid().parse(c.req.param('id'));
      const result=api.ledger.editWebPlan(who(c),id,MockWebPlanEdit.parse(await c.req.json()));
      if(result.kind==='missing')return c.json({error:'模拟计划不存在'},404);
      if(result.kind==='conflict')return c.json({error:'计划已变更，请重新查看后再决定'},409);
      if(result.kind==='invalid')return c.json({error:'请只使用此草案可用的模板，且至少保留一步'},400);
      return c.json({plan:result.plan});
    }catch(error){return failure(c,error);}
  });
  app.post(path+'/:id/confirm',async c=>{
    if(!api.allowMockChildren)return c.json({error:'当前预览未启用模拟子任务'},404);
    try{
      const id=z.uuid().parse(c.req.param('id'));
      const result=api.ledger.confirmWebPlan(who(c),id,MockWebPlanConfirm.parse(await c.req.json()),api.approvalPolicy);
      if(result.kind==='missing')return c.json({error:'模拟计划不存在'},404);
      if(result.kind==='conflict')return c.json({error:'计划已变更，请重新查看后再决定'},409);
      return c.json({plan:result.plan,duplicate:result.duplicate});
    }catch(error){return failure(c,error);}
  });
  return app;
}
