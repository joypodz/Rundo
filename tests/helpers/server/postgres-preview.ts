import {previewSteeringHook} from './preview-control-plane.ts';
import {serveHttp,Hono,bodyLimit,z} from '../../../apps/server/src/listen-http.ts';
import {openPostgresPool,type PgConnection} from '../../../apps/server/src/postgres-pool.ts';
import {timingSafeEqual} from 'node:crypto';
import {Conflict} from '../../../packages/db/src/index.ts';
import {PostgresArtifacts,postgresArtifactMigration} from '../../../packages/db/src/postgres-artifacts.ts';
import {artifactRoutes} from '../../../apps/server/src/artifact-routes.ts';
import {PostgresChildren} from '../../../packages/db/src/postgres-children.ts';
import {PostgresExecutionRepository} from '../../../packages/db/src/postgres-execution.ts';
import {PostgresMockScheduleSnapshots,postgresMockScheduleSnapshotMigration} from '../../../packages/db/src/postgres-mock-schedule-snapshot.ts';
import {PostgresMockSteering,postgresMockSteeringMigration} from '../../../packages/db/src/postgres-mock-steering.ts';
import {PostgresIntake,postgresIntakeMigration} from '../../../packages/db/src/postgres-intake.ts';
import {PostgresOutbox} from '../../../packages/db/src/postgres-outbox.ts';
import {makeProtocolFixture} from '../../../apps/server/src/protocol-fixture.ts';
import {protocolFixtureRoutes} from '../../../apps/server/src/protocol-fixture-routes.ts';
import {ApprovalDecision,Inbound,MockChildRequest,MockScheduleInstallation} from '../../../packages/protocol/src/index.ts';
import {PostgresMockDriver,postgresMockExecutionMigration,postgresMockSteeringAcknowledgementMigration} from './postgres-mock-driver.ts';
import {mockTaskProvenanceRoutes} from '../../../apps/server/src/mock-task-provenance.ts';
import {mockChildLogRoutes} from '../../../apps/server/src/mock-child-log.ts';
import {mockAgentStatusRoutes} from '../../../apps/server/src/mock-agent-status.ts';
import {PostgresMockCompletion,postgresMockCompletionMigration,readPostgresCompletionSecret} from './postgres-mock-completion.ts';
import {ExecutionWorker} from '../../../apps/server/src/execution-worker.ts';
import {sessionMcpRoutes} from '../../../apps/server/src/session-mcp.ts';
import {makeSessionWait,WaitLimit,WaitRequest} from '../../../apps/server/src/session-wait.ts';
import {localWorkspaceAliases,type ReadWorkspaceAliases} from '../../../apps/server/src/local-workspace-aliases.ts';
import {isTaskWakeMutation,type TaskWake} from '../../../apps/server/src/redis-task-wake.ts';
import {makeTaskEvents,parseEventCadence,parseEventCursor} from '../../../apps/server/src/task-events.ts';
import {mockFastTextRoutes} from '../../../apps/server/src/mock-fast-text.ts';
import {mockWorkbookRoutes} from '../../../apps/server/src/mock-workbook-routes.ts';
import {mockWorkbookNoteRoutes} from '../../../apps/server/src/mock-workbook-notes.ts';
import {PostgresWorkbookNotes,postgresWorkbookNoteMigration} from '../../../packages/db/src/postgres-workbook-notes.ts';
import {previewConsole} from '../../../apps/server/src/console.ts';
import {previewDataDir,listRegisteredAgents} from '../../../packages/protocol/src/local-preview.ts';
import {mockAgentCatalog} from '../../../apps/server/src/web-agent-catalog.ts';
import {webChannel,webTaskFeed} from '../../../apps/server/src/web-channel.ts';
import {mockWorkspaceRisk} from '../../../apps/server/src/web-workspace-risk.ts';
import {isLocalPreviewRequest} from '../../../apps/server/src/loopback.ts';
import {readPostgresSteeringFlag,readPostgresScheduleSnapshotFlag,type StorageConfig} from '../../../apps/server/src/storage.ts';
import type {RedisIngress} from '../../../apps/server/src/redis-ingress.ts';

const owner={tenant:'preview',actor:'owner'},driverId='preview-mock';
const lockNamespace=2_015_127_887;

export async function startPostgresPreview(config:Extract<StorageConfig,{kind:'postgres'}>,port:number,token:string,redisIngress?:RedisIngress,wake?:TaskWake,readWorkspaceAliases?:ReadWorkspaceAliases){
  if(!/^rundo_[a-z0-9_]{1,39}$/.test(config.schema))throw Error('PostgreSQL 预览 schema 不安全；不会改用 SQLite');
  const steeringEnabled=readPostgresSteeringFlag('postgres');
  const scheduleSnapshotEnabled=readPostgresScheduleSnapshotFlag('postgres');
  const mockChannelSecret=process.env.RUNDO_MOCK_CHANNEL_SECRET;
  if(mockChannelSecret!==undefined&&(!/^[0-9a-f]{64}$/.test(mockChannelSecret)||mockChannelSecret===token))
    throw Error('模拟渠道须使用独立的 64 位十六进制密钥');
  const completionSecret=readPostgresCompletionSecret(steeringEnabled,token,mockChannelSecret);
  let closing=false;
  const pool=openPostgresPool(config);
  let lock:PgConnection|undefined;
  pool.on('error',()=>{if(!closing)console.error('PostgreSQL 预览连接失效');});
  try{
    lock=await pool.connect();
    const got=await lock.query<{ok:boolean}>('SELECT pg_try_advisory_lock($1,hashtext($2)) AS ok',[lockNamespace,config.schema]);
    if(!got.rows[0]?.ok)throw Error('lease required');
    // The verified identifier is fixed before opening the app. No provider schema or user query is accepted.
    await lock.query('CREATE SCHEMA IF NOT EXISTS '+config.schema,[]);
    await lock.query(postgresIntakeMigration+postgresArtifactMigration+postgresWorkbookNoteMigration+postgresMockExecutionMigration+
      (steeringEnabled?postgresMockSteeringMigration+postgresMockSteeringAcknowledgementMigration:'')+
      (completionSecret?postgresMockCompletionMigration:'')+
      (scheduleSnapshotEnabled?postgresMockScheduleSnapshotMigration:''),[]);
  }catch{
    lock?.release(true);await pool.end().catch(()=>{});
    throw Error('无法打开 PostgreSQL 预览或已有实例占用 schema；不会改用 SQLite');
  }
  const steering=steeringEnabled?new PostgresMockSteering(pool):undefined;
  const scheduleSnapshots=scheduleSnapshotEnabled?new PostgresMockScheduleSnapshots(pool):undefined;
  const db=new PostgresExecutionRepository(pool,Date.now,steering),inbox=new PostgresIntake(pool),children=new PostgresChildren(pool);
  const mock=new PostgresMockDriver(pool,Date.now,steeringEnabled);
  const approvalTtl=process.env.RUNDO_PREVIEW_APPROVAL==='1'?900_000:undefined;
  const protocolFixture=mockChannelSecret===undefined?undefined:makeProtocolFixture((scope,who,event)=>{
    const admit=()=>inbox.receive(who,event,driverId,approvalTtl,true);
    return redisIngress?redisIngress.run(scope,event,admit):admit();
  },mockChannelSecret,(who,event,id)=>inbox.stopFromMockThread(who,event,id),(scope,who,event,delivery)=>{
    const admit=()=>inbox.receiveMockGitHub(who,event,delivery,approvalTtl??900_000,()=>pool.connect());
    return redisIngress?redisIngress.run(scope,event,admit):admit();
  },(_scope,who,event,delivery,id)=>inbox.stopMockGitHub(who,event,delivery,id,()=>pool.connect()));
  const worker=new ExecutionWorker(db,mock,driverId,previewSteeringHook(db,mock));
  const app=new Hono();
  app.route('/',previewConsole());
  app.route('/',webChannel());
  const expected=Buffer.from('Bearer '+token);
  app.get('/health',c=>c.json({ok:true,mode:'mock',storage:'postgres'}));
  app.use('/v1/*',async(c,next)=>{
    const got=Buffer.from(c.req.header('authorization')??'');
    if(got.length!==expected.length||!timingSafeEqual(got,expected))return c.json({error:'未授权'},401);
    c.header('Cache-Control','no-store');return next();
  });
  app.use('/v1/*',bodyLimit({maxSize:64*1024,onError:c=>c.json({error:'请求过大'},413)}));
  app.onError((error,c)=>{
    if(error instanceof Conflict)return c.json({error:error.message},409);
    if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'请求格式无效'},400);
    return c.json({error:'PostgreSQL 任务操作暂时不可用'},503);
  });
  if(wake)app.use('/v1/tasks/*',async(c,next)=>{
    await next();
    if(c.res.ok&&isTaskWakeMutation(c.req.method,c.req.path))wake.notify();
  });
  app.route('/',webTaskFeed(()=>owner,db));
  app.get('/v1/web/pulse',c=>c.json({v:1,mode:'mock-only',storage:'postgres',billing:'not-connected',nodes:null}));
  if(readWorkspaceAliases)app.route('/',localWorkspaceAliases(()=>owner,readWorkspaceAliases));
  app.route('/',mockFastTextRoutes());
  app.route('/',mockWorkbookRoutes());
  app.route('/',mockWorkbookNoteRoutes(()=>owner,new PostgresWorkbookNotes(pool)));
  app.route('/',mockAgentCatalog(()=>listRegisteredAgents(previewDataDir())));
  app.route('/',mockWorkspaceRisk());
  if(protocolFixture)app.route('/',protocolFixtureRoutes(()=>owner,protocolFixture,new PostgresOutbox(pool),db));
  app.route('/',artifactRoutes(new PostgresArtifacts(pool),()=>owner));
  app.route('/',sessionMcpRoutes(db,()=>owner,undefined,Date.now,(who,id)=>children.inputs(who,id))); // Read tools only.
  const wait=makeSessionWait(db);
  app.post('/v1/tasks/:id/await',async c=>{
    const request=WaitRequest.parse(await c.req.json());
    try{
      const result=await wait(owner,c.req.param('id'),request,c.req.raw.signal);
      return result?c.json(result):c.json({error:'任务不在允许的树中'},404);
    }catch(error){if(error instanceof WaitLimit)return c.json({error:'并发等待过多'},429);throw error;}
  });
  if(completionSecret)app.route('/',mockAgentStatusRoutes(()=>owner,new PostgresMockCompletion(pool),completionSecret,Date.now,{completionOnly:true}));
  if(scheduleSnapshots)app.get('/v1/mock/schedule-snapshots',async c=>{
    if(new URL(c.req.url).search)return c.json({error:'巡检快照不接受查询参数'},400);
    return c.json(await scheduleSnapshots.list(owner));
  });
  app.get('/v1/mock/capabilities',c=>c.json({v:1,mode:'mock-only',storage:'postgres',
    driver:{id:driverId,protocolVersion:1,recovery:true,cancellation:true,steering:steeringEnabled},
    local:{children:true,devices:false,deviceWebSocket:false,deviceOffers:false,pairing:false,pairedDevicesRequired:false,schedules:false,...(scheduleSnapshots?{scheduleSnapshots:true}:{}),artifacts:true,agentCatalog:true,workbookNotes:true,...(readWorkspaceAliases?{workspaceAliases:true}:{}),channelFixture:Boolean(protocolFixture),...(protocolFixture?.githubEnabled?{githubFixture:true}:{}),imFragments:false,fastText:true,hostedReservations:false,agentCallbacks:false,...(completionSecret?{mockCompletionIntent:true}:{})},realProviders:false}));
  if(steering){
    const request=z.strictObject({requestId:z.uuid(),text:z.string().trim().min(1).max(1000)});
    app.post('/v1/tasks/:id/steering',async c=>{
      const input=request.parse(await c.req.json()),taskId=z.uuid().parse(c.req.param('id'));
      const saved=await steering.enqueue(owner,taskId,input.requestId,input.text,'operator');
      return saved?c.json(saved,saved.duplicate?200:202):c.json({error:'模拟转向任务不可用'},404);
    });
    app.get('/v1/tasks/:id/steering',async c=>{
      const id=z.uuid().parse(c.req.param('id'));
      if(!await db.ownsTask(owner,id))return c.json({error:'任务不存在'},404);
      return c.json(await steering.snapshot(owner,id));
    });
    const review=z.strictObject({id:z.uuid(),requestId:z.uuid(),digest:z.string().regex(/^[a-f0-9]{64}$/)});
    app.post('/v1/tasks/:id/steering/review-dismiss',async c=>{
      const id=z.uuid().parse(c.req.param('id')),input=review.parse(await c.req.json());
      const saved=await steering.dismiss(owner,id,input);
      return saved?c.json(saved):c.json({error:'转向复核不存在'},404);
    });
  }
  app.post('/v1/tasks',async c=>{
    const input=Inbound.parse(await c.req.json());
    if(input.installation===MockScheduleInstallation)throw new Conflict('此接单命名空间仅用于内部模拟定时任务');
    const result=await inbox.receive(owner,input,driverId,approvalTtl);
    return c.json(result,result.duplicate?200:201);
  });
  app.route('/',mockTaskProvenanceRoutes(()=>owner,(who,id)=>db.mockTaskProvenance(who,id)));
  app.route('/',mockChildLogRoutes(()=>owner,(who,id,after)=>db.mockChildLogTrace(who,id,after)));
  app.get('/v1/tasks/:id',async c=>{
    const id=c.req.param('id'),task=await db.get(owner,id);
    if(!task)return c.json({error:'任务不存在'},404);
    const childLog=task.externalId&&await db.mockChildLogTrace(owner,id,Number.MAX_SAFE_INTEGER);
    return c.json({task,...(childLog?{mockChildLog:true}:{})});
  });
  app.post('/v1/tasks/:id/approval',async c=>{
    const task=await db.decideApproval(owner,c.req.param('id'),ApprovalDecision.parse(await c.req.json()));
    return task?c.json({task}):c.json({error:'任务不存在'},404);
  });
  app.post('/v1/tasks/:id/cancel',async c=>{
    const task=await worker.cancel(owner,c.req.param('id'));
    return task?c.json({task}):c.json({error:'任务不存在'},404);
  });
  app.post('/v1/tasks/:id/children',async c=>{
    const child=await children.spawn(owner,c.req.param('id'),MockChildRequest.parse(await c.req.json()),driverId);
    return child?c.json(child,child.duplicate?200:201):c.json({error:'父任务不存在'},404);
  });
  app.get('/v1/tasks/:id/children',async c=>{
    const list=await children.list(owner,c.req.param('id'));
    return list?c.json({children:list}):c.json({error:'父任务不存在'},404);
  });
  app.get('/v1/tasks/:id/inputs',async c=>{
    const result=await children.inputs(owner,c.req.param('id'));
    return result?c.json({inputs:result}):c.json({error:'任务不存在'},404);
  });
  app.post('/v1/tasks/:id/lease',async c=>{
    const result=await children.renew(owner,c.req.param('id'));
    return result?c.json(result):c.json({error:'子任务不存在'},404);
  });
  app.get('/v1/tasks/:id/tree',async c=>{
    const nodes=await db.taskTree(owner,c.req.param('id'));
    return nodes.length?c.json({nodes}):c.json({error:'任务不存在'},404);
  });
  const taskEvents=makeTaskEvents(db,undefined,undefined,wake);
  app.get('/v1/tasks/:id/events',async c=>{
    const query=c.req.query('after'),replay=c.req.header('Last-Event-ID');
    const after=parseEventCursor(query??replay??'0'),cadence=parseEventCadence(c.req.query('cadence'));
    if(!cadence)return c.json({error:'无效刷新频率'},400);
    if(after===undefined||(query!==undefined&&replay!==undefined&&query!==replay))return c.json({error:'无效游标'},400);
    const stream=await taskEvents(owner,c.req.param('id'),after,c.req.raw.signal,cadence);
    if(stream.kind==='missing')return c.json({error:'任务不存在'},404);
    if(stream.kind==='busy')return c.json({error:'状态流连接太多'},429);
    c.header('Content-Type','text/event-stream; charset=utf-8');
    c.header('X-Content-Type-Options','nosniff');
    return c.body(stream.body);
  });
  app.get('/v1/tasks/:id/trace',async c=>{
    const raw=c.req.query('after')??'0',after=Number(raw);
    if(!/^(0|[1-9][0-9]{0,15})$/.test(raw)||!Number.isSafeInteger(after))return c.json({error:'无效游标'},400);
    const id=c.req.param('id');
    if(!await db.get(owner,id))return c.json({error:'任务不存在'},404);
    const rows=await db.trace(owner,id,after),events=rows.slice(0,50);
    return c.json({events,nextAfter:events.at(-1)?.seq??after,hasMore:rows.length>50});
  });
  let active:Promise<void>|undefined,cursor='',nextSweep=0;
  const server=serveHttp({fetch:(request,...rest)=>isLocalPreviewRequest(request,port)?app.fetch(request,...rest):
    new Response('This preview only accepts direct local requests.',{status:403}),hostname:'127.0.0.1',port},
    ()=>console.log('Rundo local PostgreSQL Mock API ready'));
  const timer=setInterval(()=>{
    if(closing||active)return;
    active=(async()=>{
      if(Date.now()>=nextSweep){await children.expire();nextSweep=Date.now()+1000;}
      const rows=await db.runnable(cursor);
      cursor=rows.at(-1)?.id??'';
      for(const {id,...who} of rows){
        const before=wake?await db.taskState(who,id):undefined;
        const after=await worker.tick(who,id);
        if(wake&&after?.state!==before)wake.notify();
      }
    })().catch(()=>{if(!closing)console.error('PostgreSQL 预览暂时无法轮询');}).finally(()=>{active=undefined;});
  },200);
  const stop=()=>{
    if(closing)return;
    closing=true;clearInterval(timer);redisIngress?.close();wake?.close();
    server.close(async()=>{
      await active;
      lock?.release(true);
      await pool.end().catch(()=>{process.exitCode=1;});
    });
  };
  lock.on('error',stop);
  server.once('error',()=>{process.exitCode=1;stop();});
  process.once('SIGTERM',stop);
  process.once('SIGINT',stop);
}
