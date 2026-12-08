import {createHmac,randomBytes} from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { Conflict, MockDeviceError, type MockDevices, type MockPairing } from '@rundo/db';
import { MockDeviceOfferRequest, MockDeviceRequest, MockPairRequest, WebChannelSource, type Principal } from '@rundo/protocol';
import {AcpMockDriver} from '@rundo/agent-drivers/acp-mock-driver';
import type { ControlPlane } from './control-plane.ts';
import { MockIngressError, type makeMockIngress } from './mock-channel.ts';
import {makeSessionWait,WaitLimit,WaitRequest} from './session-wait.ts';
import {chooseMockRoute,MockRouteRequest,type MockOffer} from './mock-route.ts';
import {localWorkspaceAliases,type ReadWorkspaceAliases} from './local-workspace-aliases.ts';
import {isTaskWakeMutation,type TaskWake} from './redis-task-wake.ts';
import {makeTaskEvents,parseEventCadence,parseEventCursor} from './task-events.ts';
import {artifactRoutes} from './artifact-routes.ts';
import {sessionMcpRoutes} from './session-mcp.ts';
import type {makeProtocolFixture} from './protocol-fixture.ts';
import {protocolFixtureRoutes} from './protocol-fixture-routes.ts';
import {mockHostedRoutes} from './cloud-runner/mock-routes.ts';
import type {MockCredentialRehearsal} from './cloud-runner/mock-credential-rehearsal.ts';
import type {MockHostedLeases} from './cloud-runner/mock-leases.ts';
import {mockTaskProvenanceRoutes} from './mock-task-provenance.ts';
import {mockChildLogRoutes} from './mock-child-log.ts';
import {mockAgentStatusRoutes} from './mock-agent-status.ts';
import {mockFastTextRoutes} from './mock-fast-text.ts';
import {previewConsole} from './console.ts';
import {webChannel,webTaskFeed} from './web-channel.ts';
import {mockAgentCatalog,mockWebAgentDeclarations} from './web-agent-catalog.ts';
import {mockWebPlanRoutes} from './mock-web-plan-routes.ts';
import {mockReportAnnotationRoutes} from './mock-report-annotations.ts';
import {mockDiffReviewRoutes} from './mock-diff-review-routes.ts';
import {mockWorkspaceRisk} from './web-workspace-risk.ts';
import {mockWorkbookRoutes} from './mock-workbook-routes.ts';
import {mockWorkbookNoteRoutes} from './mock-workbook-notes.ts';
import {mockRiskReviewRoutes} from './mock-risk-review-routes.ts';

export function makeApp(api:ControlPlane,authenticate:(request:Request)=>Principal|undefined,mockDevices?:MockDevices,mockIngress?:ReturnType<typeof makeMockIngress>,mockPairing?:MockPairing,mockMcpWrites=false,protocolFixture?:ReturnType<typeof makeProtocolFixture>,mockDeviceSocket=false,mockSchedules=false,fragmentFixture?:ReturnType<typeof makeProtocolFixture>,hosted?:MockHostedLeases,mockAgentSecret?:string,mockDeviceGrants=false,hostedProof?:MockCredentialRehearsal,readAgents?:()=>Promise<unknown[]>,wake?:TaskWake,readWorkspaceAliases?:ReadWorkspaceAliases){
  const app=new Hono<{Variables:{principal:Principal}}>();
  const acpFixture=api.driver instanceof AcpMockDriver?api.driver:undefined;
  const modelChoiceKey=acpFixture?.allowsSyntheticModelChoice()?randomBytes(32):undefined;
  const schedulePreview=mockSchedules&&api.driverId==='preview-mock';
  const mockAgentCallbacks=mockAgentSecret!==undefined&&api.driverId==='preview-mock';
  app.get('/health',c=>c.json({ok:true,mode:'mock'}));
  app.route('/',previewConsole());
  app.route('/',webChannel());
  app.use('/v1/*',async(c,next)=>{
    const who=authenticate(c.req.raw);
    if(!who)return c.json({error:'未授权'},401);
    c.set('principal',who);
    c.header('Cache-Control','no-store');
    return next();
  });
  app.use('/v1/*',bodyLimit({maxSize:64*1024,onError:c=>c.json({error:'请求过大'},413)}));
  if(wake&&api.driverId==='preview-mock')app.use('/v1/tasks/*',async(c,next)=>{
    await next();
    if(c.res.ok&&isTaskWakeMutation(c.req.method,c.req.path))wake.notify();
  });
  const workspaceAliases=api.driverId==='preview-mock'?readWorkspaceAliases:undefined;
  if(workspaceAliases)app.route('/',localWorkspaceAliases<{Variables:{principal:Principal}}>(c=>c.get('principal'),workspaceAliases));
  app.route('/',webTaskFeed<{Variables:{principal:Principal}}>(c=>c.get('principal'),api.ledger,
    api.driverId==='preview-mock'?who=>api.ledger.pendingWebPlans(who):undefined,
    schedulePreview?who=>api.ledger.mockScheduleAttention(who):undefined,
    hosted?who=>hosted.pendingMockBrowserHandoffs(who):undefined));
  app.get('/v1/web/pulse',c=>{
    const who=c.get('principal');
    const budget=api.driverId==='preview-mock'?hosted?.budget(who):undefined;
    const mockBudget=budget&&budget.dailyLimit!==null?
      {unit:'mock-credit' as const,timeZone:'UTC' as const,used:budget.used,dailyLimit:budget.dailyLimit}:undefined;
    return c.json({v:1,mode:'mock-only',storage:'sqlite',billing:'not-connected',
      nodes:mockDevices?.pulse(who)??null,...(mockBudget?{mockBudget}:{})});
  });
  app.route('/',mockFastTextRoutes());
  if(api.driverId==='preview-mock'){
    app.route('/',mockWorkbookRoutes());
    app.route('/',mockWorkbookNoteRoutes<{Variables:{principal:Principal}}>(c=>c.get('principal'),api.ledger));
  }
  if(api.driverId==='preview-mock')app.route('/',mockWebPlanRoutes<{Variables:{principal:Principal}}>(c=>c.get('principal'),api,readAgents));
  if(readAgents)app.route('/',mockAgentCatalog(readAgents));
  const webAgentDeclarations=Boolean(readAgents&&api.driverId==='preview-mock');
  if(webAgentDeclarations)app.route('/',mockWebAgentDeclarations<{Variables:{principal:Principal}}>(c=>c.get('principal'),api.ledger));
  app.route('/',mockWorkspaceRisk());
  app.route('/',mockRiskReviewRoutes<{Variables:{principal:Principal}}>(c=>c.get('principal'),api.ledger));
  if(mockAgentCallbacks)app.route('/',mockAgentStatusRoutes<{Variables:{principal:Principal}}>(
    c=>c.get('principal'),api.ledger,mockAgentSecret!));
  if(hosted)app.route('/',mockHostedRoutes<{Variables:{principal:Principal}}>(c=>c.get('principal'),api.ledger,hosted,hostedProof));
  const negotiated=()=>{
    const driver=api.driver;
    return {
      recovery:driver.capabilities.recoveryLookup&&typeof driver.lookup==='function',
      cancellation:driver.capabilities.cancellation&&typeof driver.requestCancel==='function',
      steering:Boolean(mockDevices&&driver.capabilities.mockSteering&&typeof driver.steerMock==='function'),
    };
  };
  app.get('/v1/mock/capabilities',c=>c.json({
    v:1,mode:'mock-only',storage:'sqlite',
    driver:{id:api.driverId,protocolVersion:api.driver.capabilities.protocolVersion,...negotiated()},
    local:{children:api.allowMockChildren,devices:Boolean(mockDevices),deviceWebSocket:Boolean(mockDevices&&mockDeviceSocket),deviceOffers:Boolean(mockDevices&&api.driverId==='preview-mock'),pairing:Boolean(mockPairing),
      pairedDevicesRequired:mockDevices?.pairingRequired??false,schedules:schedulePreview,
      artifacts:Boolean(mockDevices),agentCatalog:Boolean(readAgents),...(webAgentDeclarations?{webAgentDeclarations:true}:{}),...(workspaceAliases&&c.get('principal').tenant==='preview'&&c.get('principal').actor==='owner'?{workspaceAliases:true}:{}),...(api.driverId==='preview-mock'?{workbookNotes:true}:{}),channelFixture:Boolean(protocolFixture),...(protocolFixture?.githubEnabled?{githubFixture:true}:{}),imFragments:Boolean(protocolFixture&&fragmentFixture),fastText:true,hostedReservations:Boolean(hosted),agentCallbacks:mockAgentCallbacks,...(hostedProof?{hostedCredentialRehearsal:true}:{})},
    realProviders:false,
  }));
  if(schedulePreview){
    app.get('/v1/mock/schedules',c=>c.json({schedules:api.ledger.mockSchedules(c.get('principal'))}));
    app.get('/v1/mock/observe-proposals',c=>c.json(api.ledger.mockObserveProposals(c.get('principal'))));
    app.post('/v1/mock/observe-proposals/:id/dismiss',c=>{
      const id=z.uuid().safeParse(c.req.param('id'));
      return id.success&&api.ledger.dismissMockObserveProposal(c.get('principal'),id.data)?
        c.json({id:id.data,dismissed:true}):c.json({error:'观察提议不存在'},404);
    });
    app.post('/v1/mock/schedules',async c=>{
      try{
        const saved=api.ledger.createMockSchedule(c.get('principal'),await c.req.json());
        return c.json(saved,saved.duplicate?200:201);
      }catch(error){
        if(error instanceof Conflict)return c.json({error:error.message},409);
        if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'定时任务格式无效'},400);
        return c.json({error:'暂时无法保存模拟定时任务'},503);
      }
    });
    app.post('/v1/mock/schedules/:id/stop',c=>{
      const id=z.uuid().safeParse(c.req.param('id'));
      if(!id.success)return c.json({error:'定时任务不存在'},404);
      const stopped=api.ledger.stopMockSchedule(c.get('principal'),id.data);
      return stopped?c.json({schedule:stopped}):c.json({error:'定时任务不存在'},404);
    });
  }
  if(mockDevices&&api.driverId==='preview-mock')app.get('/v1/mock/route/nodes',c=>{
    try{return c.json({mockOnly:true,nodes:mockDevices.idleNodes(c.get('principal'))});}
    catch{return c.json({error:'暂时无法查看可用模拟节点'},503);}
  });
  if(mockDevices)app.post('/v1/mock/route',async c=>{
    try{
      const request=MockRouteRequest.parse(await c.req.json());
      const flags=negotiated();
      const features=(['recovery','cancellation','steering'] as const).filter(feature=>flags[feature]);
      const catalog:MockOffer[]=[{id:api.driverId,execution:api.driver.capabilities.execution,features,
        authorized:api.driverId==='preview-mock',available:true}];
      if(api.driverId==='preview-mock'&&(request.execution==='local'||request.nodeId||request.agentId==='preview-mock-device')){
        for(const nodeId of mockDevices.idleNodes(c.get('principal')))
          catalog.push({id:'preview-mock-device',execution:'local',nodeId,features:[],authorized:true,available:true});
      }
      const plan=chooseMockRoute(catalog,request);
      return plan?c.json({v:1,plan,dispatched:false}):c.json({error:'没有满足约束的可用模拟执行端'},404);
    }catch(error){
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'路由请求格式无效'},400);
      return c.json({error:'暂时无法预览路由'},503);
    }
  });
  if(mockDevices)app.route('/',sessionMcpRoutes<{Variables:{principal:Principal}}>(api.ledger,c=>c.get('principal'),mockMcpWrites?api:undefined,Date.now,
    (who,id)=>api.ledger.childInputs(who,id),(who,id)=>api.ledger.isDirectTask(who,id)));
  if(mockDevices&&api.driverId==='preview-mock')app.get('/v1/tasks/:id/mock-device-offers',c=>{
    const taskId=z.uuid().safeParse(c.req.param('id'));
    if(!taskId.success)return c.json({error:'任务或模拟设备状态不存在'},404);
    try{
      const history=mockDevices.offerHistoryForTask(c.get('principal'),taskId.data);
      if(history===undefined)return c.json({error:'任务或模拟设备状态不存在'},404);
      return c.json({mockOnly:true,taskId:taskId.data,...history});
    }catch{return c.json({error:'暂时无法核实模拟设备状态'},503);}
  });
  if(mockDevices&&api.driverId==='preview-mock')app.get('/v1/mock/device-offers/:id/events',c=>{
    const offer=z.uuid().safeParse(c.req.param('id'));
    const overview=offer.success?mockDevices.offerOverview(c.get('principal'),offer.data):undefined;
    return overview?c.json({...overview,mockOnly:true}):c.json({error:'模拟设备指派不存在'},404);
  });
  if(mockDevices&&api.driverId==='preview-mock')app.post('/v1/mock/device-offers/:id/revoke',c=>{
    const id=z.uuid().safeParse(c.req.param('id'));
    if(!id.success)return c.json({error:'模拟设备指派不存在'},404);
    try{
      const outcome=mockDevices.revokeOffer(c.get('principal'),id.data);
      return outcome?c.json(outcome):c.json({error:'模拟设备指派不存在'},404);
    }catch(error){
      if(error instanceof MockDeviceError)return c.json({error:error.code},409);
      return c.json({error:'暂时无法撤回模拟设备指派'},503);
    }
  });
  if(mockDevices&&api.driverId==='preview-mock')app.post('/v1/mock/device-offers',async c=>{
    try{
      const outcome=mockDevices.offer(c.get('principal'),MockDeviceOfferRequest.parse(await c.req.json()));
      return c.json(outcome,outcome.duplicate?200:201);
    }catch(error){
      if(error instanceof MockDeviceError)return c.json({error:error.code},
        ['offline','task_unavailable'].includes(error.code)?404:409);
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'模拟设备指派格式无效'},400);
      return c.json({error:'暂时无法记录模拟设备指派'},503);
    }
  });
  if(mockDevices)app.post('/v1/mock/devices',async c=>{
    try{
      return c.json(mockDevices.request(c.get('principal'),MockDeviceRequest.parse(await c.req.json())));
    }catch(error){
      if(error instanceof MockDeviceError)return c.json({error:error.code},error.code==='unpaired'?403:['offline','offer_unavailable','task_unavailable'].includes(error.code)?404:409);
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'设备消息格式无效'},400);
      return c.json({error:'暂时无法记录模拟设备状态'},503);
    }
  });
  if(mockPairing&&mockDeviceGrants)app.post('/v1/mock/pair/grant',async c=>{
    try{
      const {nodeId}=z.strictObject({nodeId:z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/)}).parse(await c.req.json());
      const granted=mockPairing.issueDeviceGrant(c.get('principal'),nodeId);
      return granted?c.json(granted,201):c.json({error:'模拟设备尚未配对'},404);
    }catch(error){
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'模拟设备凭证格式无效'},400);
      return c.json({error:'暂时无法签发模拟设备凭证'},503);
    }
  });
  if(mockPairing&&mockDevices)app.get('/v1/mock/pair/nodes',c=>{
    try{
      return c.json({v:1,mockOnly:true,nodes:mockPairing.pairedNodes(c.get('principal'))});
    }catch{return c.json({error:'暂时无法读取已配对节点'},503);}
  });
  if(mockPairing)app.post('/v1/mock/pair',async c=>{
    try{
      const outcome=mockPairing.request(c.get('principal'),MockPairRequest.parse(await c.req.json()));
      if(outcome.kind==='refused')return c.json({error:'模拟配对不能继续'},409);
      if(outcome.kind==='limit')return c.json({error:'模拟配对名额用尽'},429);
      return c.json(outcome);
    }catch(error){
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'模拟配对消息格式无效'},400);
      return c.json({error:'暂时无法保存模拟配对'},503);
    }
  });
  if(mockDevices){
    const steering=z.strictObject({requestId:z.uuid(),text:z.string().trim().min(1).max(1000)});
    app.post('/v1/tasks/:id/steering',async c=>{
      try{
        const req=steering.parse(await c.req.json());
        const saved=api.submitMockSteer(c.get('principal'),c.req.param('id'),req.requestId,req.text);
        return saved?c.json(saved,saved.duplicate?200:202):c.json({error:'预览任务或能力不存在'},404);
      }catch(error){
        if(error instanceof Conflict)return c.json({error:error.message},409);
        if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'转向请求格式无效'},400);
        return c.json({error:'暂时无法保存转向请求'},503);
      }
    });
    app.get('/v1/tasks/:id/steering',c=>{
      const requests=api.ledger.mockSteering(c.get('principal'),c.req.param('id'));
      return requests?c.json({requests,reviews:api.ledger.mockSteeringReviewChoices(c.get('principal'),c.req.param('id'))}):c.json({error:'任务不存在'},404);
    });
    const steerReview=z.strictObject({id:z.uuid(),requestId:z.uuid(),digest:z.string().regex(/^[a-f0-9]{64}$/)});
    app.post('/v1/tasks/:id/steering/review-dismiss',async c=>{
      if(api.driverId!=='preview-mock'||!api.driver.capabilities.mockSteering)return c.json({error:'复核能力不可用'},404);
      try{
        const req=steerReview.parse(await c.req.json());
        const result=api.ledger.dismissMockSteeringReview(c.get('principal'),c.req.param('id'),req);
        return result?c.json(result):c.json({error:'转向复核不存在'},404);
      }catch(error){
        if(error instanceof Conflict)return c.json({error:error.message},409);
        if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'格式无效'},400);
        return c.json({error:'暂时无法记录转向复核'},503);
      }
    });
    app.route('/',artifactRoutes<{Variables:{principal:Principal}}>(api.ledger,c=>c.get('principal')));
    app.route('/',mockDiffReviewRoutes<{Variables:{principal:Principal}}>(c=>c.get('principal'),api.ledger));
    if(api.driverId==='preview-mock')app.route('/',mockReportAnnotationRoutes<{Variables:{principal:Principal}}>(c=>c.get('principal'),api.ledger));
  }
  if(protocolFixture)app.route('/',protocolFixtureRoutes<{Variables:{principal:Principal}}>(
    c=>c.get('principal'),protocolFixture,api.ledger,api.ledger,fragmentFixture));
  if(mockIngress)app.post('/v1/mock/channel',async c=>{
    try{
      const result=mockIngress(c.get('principal'),new Uint8Array(await c.req.arrayBuffer()),
        c.req.header('x-rundo-timestamp')??'',c.req.header('x-rundo-signature')??'');
      return c.json(result,result.duplicate?200:201);
    }catch(error){
      if(error instanceof MockIngressError)return c.json({error:error.message},error.status);
      if(error instanceof Conflict)return c.json({error:error.message},409);
      return c.json({error:'暂时无法接收模拟渠道消息'},503);
    }
  });
  if(mockIngress){
    const threadId=z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
    const ackRequest=z.strictObject({thread:threadId,id:z.string().regex(/^[0-9a-f-]{36}:terminal$/)});
    app.get('/v1/mock/channel/receipts',c=>{
      const parsed=threadId.safeParse(c.req.query('thread'));
      if(!parsed.success)return c.json({error:'模拟渠道线程格式无效'},400);
      return c.json({messages:api.ledger.mockReceipts(c.get('principal'),parsed.data)});
    });
    app.post('/v1/mock/channel/receipts/ack',async c=>{
      try{
        const {thread,id}=ackRequest.parse(await c.req.json());
        const result=api.ledger.ackMockReceipt(c.get('principal'),thread,id);
        return result?c.json(result):c.json({error:'模拟回执不存在或不可确认'},404);
      }catch(error){
        if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'模拟回执格式无效'},400);
        return c.json({error:'暂时无法确认模拟回执'},503);
      }
    });
  }
  app.post('/v1/tasks',async c=>{
    try{
      const result=api.receive(c.get('principal'),await c.req.json());
      return c.json(result,result.duplicate?200:201);
    }catch(error){
      if(error instanceof Conflict)return c.json({error:error.message},409);
      if(error instanceof z.ZodError || error instanceof SyntaxError)return c.json({error:'请求格式无效'},400);
      return c.json({error:'暂时无法接单'},503);
    }
  });
  app.get('/v1/receipts',c=>c.json({messages:api.ledger.receipts(c.get('principal'))}));
  app.post('/v1/tasks/:id/children',async c=>{
    try{
      const result=api.spawnMockChild(c.get('principal'),c.req.param('id'),await c.req.json());
      return result?c.json(result,result.duplicate?200:201):c.json({error:'父任务不存在或未启用'},404);
    }catch(error){
      if(error instanceof Conflict)return c.json({error:error.message},409);
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'子任务格式无效'},400);
      return c.json({error:'暂时无法创建子任务'},503);
    }
  });
  app.get('/v1/tasks/:id/inputs',c=>{
    const inputs=api.ledger.childInputs(c.get('principal'),c.req.param('id'));
    return inputs?c.json({inputs}):c.json({error:'任务不存在'},404);
  });
  app.get('/v1/tasks/:id/children',c=>{
    const children=api.ledger.children(c.get('principal'),c.req.param('id'));
    return children?c.json({children}):c.json({error:'任务不存在'},404);
  });
  app.post('/v1/tasks/:id/lease',c=>{
    try{
      const lease=api.ledger.renewChildLease(c.get('principal'),c.req.param('id'));
      return lease?c.json(lease):c.json({error:'子任务租约不存在'},404);
    }catch(error){
      if(error instanceof Conflict)return c.json({error:error.message},409);
      return c.json({error:'暂时无法续期'},503);
    }
  });
  const wait=makeSessionWait(api.ledger);
  app.post('/v1/tasks/:id/await',async c=>{
    try{
      const input=WaitRequest.parse(await c.req.json());
      const state=await wait(c.get('principal'),c.req.param('id'),input,c.req.raw.signal);
      return state?c.json(state):c.json({error:'会话树内找不到指定子任务'},404);
    }catch(error){
      if(error instanceof WaitLimit)return c.json({error:'等待请求太多'},429);
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'等待请求格式无效'},400);
      return c.json({error:'暂时无法查询子任务'},503);
    }
  });
  app.get('/v1/tasks/:id/tree',c=>{
    const nodes=api.ledger.taskTree(c.get('principal'),c.req.param('id'),c.req.query('mockTiming')==='1');
    return nodes.length?c.json({nodes}):c.json({error:'任务不存在'},404);
  });
  const taskEvents=makeTaskEvents(api.ledger,undefined,undefined,api.driverId==='preview-mock'?wake:undefined);
  app.get('/v1/tasks/:id/events',async c=>{
    const query=c.req.query('after'),replay=c.req.header('Last-Event-ID');
    const after=parseEventCursor(query??replay??'0'),cadence=parseEventCadence(c.req.query('cadence'));
    if(!cadence)return c.json({error:'无效刷新频率'},400);
    if(after===undefined||(query!==undefined&&replay!==undefined&&query!==replay))
      return c.json({error:'无效游标'},400);
    const channel=await taskEvents(c.get('principal'),c.req.param('id'),after,c.req.raw.signal,cadence);
    if(channel.kind==='missing')return c.json({error:'任务不存在'},404);
    if(channel.kind==='busy')return c.json({error:'状态流连接太多'},429);
    c.header('Content-Type','text/event-stream; charset=utf-8');
    c.header('Cache-Control','no-store');
    c.header('X-Content-Type-Options','nosniff');
    return c.body(channel.body);
  });
  app.get('/v1/tasks/:id/trace',c=>{
    const raw=c.req.query('after')??'0',after=Number(raw);
    if(!/^(0|[1-9][0-9]{0,15})$/.test(raw)||!Number.isSafeInteger(after))
      return c.json({error:'无效游标'},400);
    const who=c.get('principal'),id=c.req.param('id');
    if(!api.ledger.ownsTask(who,id))return c.json({error:'任务不存在'},404);
    const rows=api.ledger.trace(who,id,after);
    const events=rows.slice(0,50);
    return c.json({events,nextAfter:events.at(-1)?.seq??after,hasMore:rows.length>50});
  });
  const inAcpFixture=(task:ReturnType<ControlPlane['get']>)=>Boolean(task&&acpFixture&&
    task.driverId===api.driverId&&task.channel===WebChannelSource.channel&&
    task.installation===WebChannelSource.installation&&task.thread===WebChannelSource.thread);
  const issueModelChoice=(who:Principal,taskId:string,fence:string,category:string,configId:string,value:string)=>
    createHmac('sha256',modelChoiceKey!).update(JSON.stringify(['fixture-model-choice-v1',who.tenant,who.actor,taskId,
      fence,category,configId,value])).digest('hex');
  if(acpFixture)app.get('/v1/tasks/:id/mock-session-models',c=>{
    const who=c.get('principal'),id=z.uuid().safeParse(c.req.param('id')),task=id.success?api.get(who,id.data):undefined;
    if(!task||!inAcpFixture(task))return c.json({error:'任务或模型选项不存在'},404);
    const available=task.state==='running'&&task.externalId?task.externalId:undefined;
    const editable=modelChoiceKey&&available?acpFixture.getSyntheticModelChoiceCatalog(available):undefined;
    const catalog=editable?.catalog??(available?acpFixture.getSessionModelOptions(available):undefined);
    const groups=catalog?.status==='available'?catalog.options.map(option=>{
      const choices=option.options.flatMap(row=>'choices' in row?row.choices:[row]);
      return {category:option.category,name:option.name,choices:choices.map(choice=>{
        const current=choice.value===option.currentValue;
        return {name:choice.name,current,...(editable&&!current?
          {choiceKey:issueModelChoice(who,task.id,editable.fence,option.category,option.configId,choice.value)}:{})};
      })};
    }):[];
    return c.json({mockOnly:true,source:'synthetic-acp-v2',readOnly:!editable,taskId:task.id,groups});
  });
  if(acpFixture&&modelChoiceKey)app.post('/v1/tasks/:id/mock-session-models/choice',async c=>{
    const who=c.get('principal'),id=z.uuid().safeParse(c.req.param('id')),task=id.success?api.get(who,id.data):undefined;
    if(!task||!inAcpFixture(task))return c.json({error:'任务或模型选项不存在'},404);
    const input=z.strictObject({choiceKey:z.string().regex(/^[a-f0-9]{64}$/)}).safeParse(await c.req.json().catch(()=>null));
    if(!input.success)return c.json({error:'模拟选择格式无效'},400);
    const editable=task.state==='running'&&!task.cancelPending&&task.externalId?
      acpFixture.getSyntheticModelChoiceCatalog(task.externalId):undefined;
    if(!editable||!task.externalId)return c.json({error:'没有可写的原模拟会话'},409);
    for(const option of editable.catalog.options){
      const choices=option.options.flatMap(row=>'choices' in row?row.choices:[row]);
      const choice=choices.find(({value})=>value!==option.currentValue&&input.data.choiceKey===
        issueModelChoice(who,task.id,editable.fence,option.category,option.configId,value));
      if(!choice)continue;
      try{
        const outcome=await acpFixture.chooseSyntheticSessionModel(task.externalId,editable.fence,
          {category:option.category,configId:option.configId,value:choice.value});
        return c.json({mockOnly:true,status:outcome.status},outcome.status==='confirmed'?200:409);
      }catch{return c.json({error:'模拟选项已变化，请重新读取'},409);}
    }
    return c.json({error:'模拟选项已变化，请重新读取'},409);
  });
  if(api.driverId==='preview-mock')app.route('/',mockTaskProvenanceRoutes<{Variables:{principal:Principal}}>(c=>c.get('principal'),
    (who,id)=>api.ledger.mockTaskProvenance(who,id)));
  const childLogEnabled=api.allowMockChildren&&api.driverId==='preview-mock';
  if(childLogEnabled)app.route('/',mockChildLogRoutes<{Variables:{principal:Principal}}>(c=>c.get('principal'),
    (who,id,after)=>api.ledger.mockChildLogTrace(who,id,after)));
  app.get('/v1/tasks/:id',c=>{
    const who=c.get('principal'),id=c.req.param('id'),task=api.get(who,id);
    if(!task)return c.json({error:'任务不存在'},404);
    const childLog=childLogEnabled&&task.externalId&&api.ledger.mockChildLogTrace(who,id,Number.MAX_SAFE_INTEGER);
    return c.json({task,...(inAcpFixture(task)?{mockSessionModels:true}:{}),...(childLog?{mockChildLog:true}:{})});
  });
  app.post('/v1/tasks/:id/approval',async c=>{
    try{
      const task=api.approve(c.get('principal'),c.req.param('id'),await c.req.json());
      return task?c.json({task}):c.json({error:'任务不存在'},404);
    }catch(error){
      if(error instanceof Conflict)return c.json({error:error.message},409);
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'审批格式无效'},400);
      return c.json({error:'暂时无法记录审批'},503);
    }
  });
  app.post('/v1/tasks/:id/cancel',async c=>{
    const task=await api.cancel(c.get('principal'),c.req.param('id'));
    return task?c.json({task}):c.json({error:'任务不存在'},404);
  });
  return app;
}
